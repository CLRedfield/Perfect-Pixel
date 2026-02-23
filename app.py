"""
Perfect Pixel — 像素画精修处理工具 (Enhanced v2)
基于 perfectPixel 库的 Gradio Web UI
功能：网格检测、颜色量化(OKLab)、色阶降低、背景去除、
      形态学清理、锯齿清理、透明度处理、主导色阈值
运行: uv run --with gradio --with opencv-python python app.py
"""

import os
import tempfile
import zipfile
import numpy as np
import cv2
import gradio as gr
from perfect_pixel import get_perfect_pixel
from perfect_pixel.perfect_pixel import (
    detect_grid_scale, refine_grids,
    sample_center, sample_median, sample_majority,
)


# ═══════════════════════════════════════════════════════════════
#  OKLab 色彩空间
# ═══════════════════════════════════════════════════════════════

def _srgb_to_linear(c):
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)

def _linear_to_srgb(c):
    return np.where(c <= 0.0031308, c * 12.92,
                    1.055 * np.power(np.maximum(c, 1e-10), 1.0 / 2.4) - 0.055)

def rgb_to_oklab(rgb_u8):
    """RGB uint8 (N,3) → OKLab float64 (N,3)"""
    rgb = rgb_u8.astype(np.float64) / 255.0
    r, g, b = rgb[:, 0], rgb[:, 1], rgb[:, 2]
    lr, lg, lb = _srgb_to_linear(r), _srgb_to_linear(g), _srgb_to_linear(b)
    l = 0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb
    m = 0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb
    s = 0.0883024619 * lr + 0.2164607794 * lg + 0.6652567587 * lb
    l_, m_, s_ = np.cbrt(np.maximum(l, 0)), np.cbrt(np.maximum(m, 0)), np.cbrt(np.maximum(s, 0))
    L  =  0.2104542553 * l_ + 0.7936177850 * m_ - 0.0040720468 * s_
    a  =  1.9779984951 * l_ - 2.4285922050 * m_ + 0.4505937099 * s_
    bk =  0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_
    return np.stack([L, a, bk], axis=-1)

def oklab_to_rgb(lab):
    """OKLab float64 (N,3) → RGB uint8 (N,3)"""
    L, a, bk = lab[:, 0], lab[:, 1], lab[:, 2]
    l_ = L + 0.3963377774 * a + 0.2158037573 * bk
    m_ = L - 0.1055613458 * a - 0.0638541728 * bk
    s_ = L - 0.0894841775 * a - 1.2914855480 * bk
    l, m, s = l_ ** 3, m_ ** 3, s_ ** 3
    r = +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s
    g = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s
    b = -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s
    rgb = np.stack([_linear_to_srgb(r), _linear_to_srgb(g), _linear_to_srgb(b)], axis=-1)
    return np.clip(rgb * 255, 0, 255).astype(np.uint8)


# ═══════════════════════════════════════════════════════════════
#  颜色量化 — 最远点贪心 + OKLab 支持
# ═══════════════════════════════════════════════════════════════

def reduce_colors(image_rgb, max_colors, color_space="RGB"):
    """保留差异最大的 N 种颜色 (Farthest Point Sampling)。"""
    max_colors = int(max_colors)
    if max_colors <= 0:
        return image_rgb
    H, W = image_rgb.shape[:2]
    pixels = image_rgb[:, :, :3].astype(np.float32).reshape(-1, 3)

    unique_rgb, inverse, counts = np.unique(
        pixels, axis=0, return_inverse=True, return_counts=True
    )
    n = len(unique_rgb)
    if n <= max_colors:
        return image_rgb

    # 在选定空间计算距离
    if color_space == "OKLab":
        unique_cs = rgb_to_oklab(unique_rgb.astype(np.uint8)).astype(np.float64)
    else:
        unique_cs = unique_rgb.astype(np.float64)

    weights = counts.astype(np.float64) / counts.sum()
    selected = [int(np.argmax(weights))]
    min_dist = np.full(n, np.inf, dtype=np.float64)

    for _ in range(max_colors - 1):
        d = np.sum((unique_cs - unique_cs[selected[-1]]) ** 2, axis=1)
        min_dist = np.minimum(min_dist, d)
        wd = min_dist * (1.0 + weights * 5.0)
        for idx in selected:
            wd[idx] = -1.0
        selected.append(int(np.argmax(wd)))

    palette_rgb = unique_rgb[selected]
    palette_cs = unique_cs[selected]
    dists = np.sum((unique_cs[:, None, :] - palette_cs[None, :, :]) ** 2, axis=2)
    labels = np.argmin(dists, axis=1)
    result = palette_rgb[labels[inverse]].reshape(H, W, 3)
    result = np.clip(np.rint(result), 0, 255).astype(np.uint8)

    if image_rgb.shape[2] == 4:
        result = np.concatenate([result, image_rgb[:, :, 3:]], axis=2)
    return result


# ═══════════════════════════════════════════════════════════════
#  色阶降低 (Posterize)
# ═══════════════════════════════════════════════════════════════

def posterize(image, bits):
    bits = int(bits)
    if bits >= 8 or bits < 1:
        return image
    levels = 2 ** bits
    step = 256.0 / levels
    rgb = image[:, :, :3].astype(np.float32)
    rgb = (np.floor(rgb / step) * step + step / 2.0)
    rgb = np.clip(rgb, 0, 255).astype(np.uint8)
    if image.shape[2] == 4:
        return np.concatenate([rgb, image[:, :, 3:]], axis=2)
    return rgb


# ═══════════════════════════════════════════════════════════════
#  形态学清理 — 去除孤立杂色像素
# ═══════════════════════════════════════════════════════════════

def morphological_cleanup(image):
    """将与所有 4 邻域都不同的孤立像素替换为最常见邻居颜色。"""
    rgb = image[:, :, :3].copy()
    H, W, C = rgb.shape
    padded = np.pad(rgb, ((1, 1), (1, 1), (0, 0)), mode="edge")
    up    = padded[0:H,   1:W+1]
    down  = padded[2:H+2, 1:W+1]
    left  = padded[1:H+1, 0:W]
    right = padded[1:H+1, 2:W+2]

    isolated = (
        np.any(rgb != up,    axis=2) &
        np.any(rgb != down,  axis=2) &
        np.any(rgb != left,  axis=2) &
        np.any(rgb != right, axis=2)
    )
    ys, xs = np.where(isolated)
    for y, x in zip(ys, xs):
        nb = [up[y, x], down[y, x], left[y, x], right[y, x]]
        best, best_c = nb[0], 0
        for n in nb:
            c = sum(1 for n2 in nb if np.array_equal(n, n2))
            if c > best_c:
                best_c, best = c, n
        rgb[y, x] = best

    if image.shape[2] == 4:
        return np.concatenate([rgb, image[:, :, 3:]], axis=2)
    return rgb


# ═══════════════════════════════════════════════════════════════
#  锯齿清理 — 去除微小过渡色
# ═══════════════════════════════════════════════════════════════

def antialias_cleanup(image, threshold=30):
    """用 8 邻域中位数替换与邻域色差小于阈值的过渡色像素。"""
    rgb = image[:, :, :3].astype(np.float32)
    H, W, C = rgb.shape
    padded = np.pad(rgb, ((1, 1), (1, 1), (0, 0)), mode="edge")
    neighbors = []
    for dy in range(-1, 2):
        for dx in range(-1, 2):
            if dy == 0 and dx == 0:
                continue
            neighbors.append(padded[1+dy:H+1+dy, 1+dx:W+1+dx])
    med = np.median(np.stack(neighbors, axis=0), axis=0)
    dist = np.sqrt(np.sum((rgb - med) ** 2, axis=2))
    mask = (dist > 0) & (dist < threshold)
    result = image[:, :, :3].copy()
    result[mask] = np.clip(np.rint(med[mask]), 0, 255).astype(np.uint8)
    if image.shape[2] == 4:
        return np.concatenate([result, image[:, :, 3:]], axis=2)
    return result


# ═══════════════════════════════════════════════════════════════
#  背景去除
# ═══════════════════════════════════════════════════════════════

def _hex_to_rgb(h):
    h = h.lstrip("#")
    if len(h) == 6:
        return [int(h[i:i+2], 16) for i in (0, 2, 4)]
    return [255, 255, 255]

def remove_background(image, bg_hex, tolerance, to_transparent):
    bg = np.array(_hex_to_rgb(bg_hex), dtype=np.float32)
    rgb = image[:, :, :3].astype(np.float32)
    H, W = rgb.shape[:2]
    dist = np.sqrt(np.sum((rgb - bg) ** 2, axis=2))
    bg_mask = dist <= tolerance

    if to_transparent:
        if image.shape[2] == 4:
            result = image.copy()
        else:
            result = np.zeros((H, W, 4), dtype=np.uint8)
            result[:, :, :3] = image[:, :, :3]
            result[:, :, 3] = 255
        result[bg_mask, 3] = 0
        return result
    else:
        result = image.copy()
        result[bg_mask, :3] = np.array(_hex_to_rgb(bg_hex), dtype=np.uint8)
        return result


# ═══════════════════════════════════════════════════════════════
#  透明度二值化
# ═══════════════════════════════════════════════════════════════

def binarize_alpha(image, threshold=128):
    if image.shape[2] != 4:
        return image
    result = image.copy()
    result[:, :, 3] = np.where(result[:, :, 3] >= threshold, 255, 0).astype(np.uint8)
    return result


# ═══════════════════════════════════════════════════════════════
#  主导色阈值采样
# ═══════════════════════════════════════════════════════════════

def sample_dominant(image, x_coords, y_coords, threshold, fallback="center"):
    """格子内最常见颜色占比 >= threshold 时直接取该色，否则回退。"""
    H, W = image.shape[:2]
    C = image.shape[2]
    x = np.asarray(x_coords, dtype=np.int32)
    y = np.asarray(y_coords, dtype=np.int32)
    nx, ny = len(x) - 1, len(y) - 1
    out = np.empty((ny, nx, C), dtype=np.uint8)

    for j in range(ny):
        y0, y1 = max(0, int(y[j])), min(H, int(y[j + 1]))
        if y1 <= y0:
            y1 = min(y0 + 1, H)
        for i in range(nx):
            x0, x1 = max(0, int(x[i])), min(W, int(x[i + 1]))
            if x1 <= x0:
                x1 = min(x0 + 1, W)
            cell = image[y0:y1, x0:x1].reshape(-1, C)
            n = cell.shape[0]
            if n == 0:
                out[j, i] = 0
                continue
            unique, counts = np.unique(cell, axis=0, return_counts=True)
            mi = int(np.argmax(counts))
            if counts[mi] / n >= threshold:
                out[j, i] = unique[mi]
            elif fallback == "median":
                out[j, i] = np.clip(np.median(cell.astype(np.float32), axis=0), 0, 255).astype(np.uint8)
            else:
                cy, cx = (y0 + y1) // 2, (x0 + x1) // 2
                out[j, i] = image[min(cy, H - 1), min(cx, W - 1)]
    return out


# ═══════════════════════════════════════════════════════════════
#  完整处理流水线
# ═══════════════════════════════════════════════════════════════

def process_image(
    image,
    sample_method, processing_order, scale_factor,
    max_colors, color_space, enable_posterize, posterize_bits,
    grid_w, grid_h, min_size, peak_width, refine_intensity, fix_square,
    enable_dominant, dominant_threshold,
    enable_morph, enable_aa, aa_threshold,
    enable_bg, bg_color, bg_tolerance, bg_transparent,
    enable_alpha_bin, alpha_threshold,
):
    if image is None:
        raise gr.Error("请先上传一张图片！")

    rgb = np.asarray(image, dtype=np.uint8)
    if rgb.ndim == 2:
        rgb = np.stack([rgb] * 3, axis=-1)
    elif rgb.shape[2] == 4:
        rgb = rgb[:, :, :3]

    grid_size = None
    if int(grid_w) > 0 and int(grid_h) > 0:
        grid_size = (int(grid_w), int(grid_h))

    # ── 色彩预处理（先量化模式）──
    pre_img = rgb
    if processing_order == "先量化再对齐":
        if int(max_colors) > 0:
            pre_img = reduce_colors(pre_img, int(max_colors), color_space)
        if enable_posterize and int(posterize_bits) < 8:
            pre_img = posterize(pre_img, int(posterize_bits))

    # ── 网格对齐 ──
    if enable_dominant and float(dominant_threshold) > 0:
        # 自定义管线：检测 + 修正 + 主导色采样
        if grid_size is not None:
            gw, gh = grid_size
        else:
            gw, gh = detect_grid_scale(pre_img, peak_width=int(peak_width),
                                       max_ratio=1.5, min_size=float(min_size))
        if gw is None or gh is None:
            raise gr.Error("网格检测失败，请调整参数或手动指定网格大小。")
        x_coords, y_coords = refine_grids(pre_img, gw, gh, float(refine_intensity))
        out = sample_dominant(pre_img, x_coords, y_coords,
                              float(dominant_threshold), fallback=sample_method)
        w = len(x_coords) - 1
        h = len(y_coords) - 1
        if fix_square and abs(w - h) == 1:
            if w > h:
                out = out[:, :-1] if w % 2 == 1 else np.concatenate([out[:1, :], out], axis=0)
            else:
                out = out[:-1, :] if h % 2 == 1 else np.concatenate([out[:, :1], out], axis=1)
            h, w = out.shape[:2]
    else:
        w, h, out = get_perfect_pixel(
            pre_img, sample_method=sample_method, grid_size=grid_size,
            min_size=float(min_size), peak_width=int(peak_width),
            refine_intensity=float(refine_intensity), fix_square=bool(fix_square), debug=False,
        )

    if w is None or h is None:
        raise gr.Error("网格检测失败，请调整参数或手动指定网格大小。")

    out = out.astype(np.uint8) if out.dtype != np.uint8 else out

    # ── 色彩后处理（先对齐模式）──
    if processing_order == "先对齐再量化 (质量优先)":
        if int(max_colors) > 0:
            out = reduce_colors(out, int(max_colors), color_space)
        if enable_posterize and int(posterize_bits) < 8:
            out = posterize(out, int(posterize_bits))

    # ── 图像清理 ──
    if enable_morph:
        out = morphological_cleanup(out)
    if enable_aa:
        out = antialias_cleanup(out, float(aa_threshold))

    # ── 背景处理 ──
    if enable_bg:
        out = remove_background(out, bg_color, float(bg_tolerance), bool(bg_transparent))
    if enable_alpha_bin and out.shape[2] == 4:
        out = binarize_alpha(out, int(alpha_threshold))

    # ── 统计 ──
    color_ch = out[:, :, :3]
    actual_colors = len(np.unique(color_ch.reshape(-1, 3), axis=0))
    has_alpha = out.shape[2] == 4

    # ── 放大 ──
    sf = max(1, int(scale_factor))
    out_scaled = cv2.resize(out, (w * sf, h * sf), interpolation=cv2.INTER_NEAREST)

    # ── 信息 ──
    lines = [
        "✅ 处理完成",
        "─" * 26,
        f"检测网格：{w} × {h}",
        f"原图尺寸：{rgb.shape[1]} × {rgb.shape[0]}",
        f"放大尺寸：{w * sf} × {h * sf}（{sf}x）",
        f"实际颜色：{actual_colors} 种",
        f"色彩空间：{color_space}",
        f"采样方法：{sample_method}",
        f"处理顺序：{processing_order}",
    ]
    if enable_posterize and int(posterize_bits) < 8:
        lines.append(f"色阶降低：{posterize_bits} bit")
    if enable_dominant:
        lines.append(f"主导色阈值：{dominant_threshold}")
    if enable_morph:
        lines.append("形态学清理：✔")
    if enable_aa:
        lines.append(f"锯齿清理：阈值 {aa_threshold}")
    if enable_bg:
        lines.append(f"背景去除：{bg_color}  容差 {bg_tolerance}")
    if has_alpha:
        lines.append("输出格式：RGBA（含透明通道）")
    info = "\n".join(lines)

    # ── ZIP 打包 ──
    ext = ".png"
    tmp = tempfile.NamedTemporaryFile(suffix=".zip", delete=False)
    with zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED) as zf:
        if has_alpha:
            _, buf1 = cv2.imencode(ext, cv2.cvtColor(out, cv2.COLOR_RGBA2BGRA))
            _, buf2 = cv2.imencode(ext, cv2.cvtColor(out_scaled, cv2.COLOR_RGBA2BGRA))
        else:
            _, buf1 = cv2.imencode(ext, cv2.cvtColor(out, cv2.COLOR_RGB2BGR))
            _, buf2 = cv2.imencode(ext, cv2.cvtColor(out_scaled, cv2.COLOR_RGB2BGR))
        zf.writestr(f"pixel_perfect_{w}x{h}{ext}", buf1.tobytes())
        zf.writestr(f"pixel_perfect_{w}x{h}_{sf}x{ext}", buf2.tobytes())
    tmp_path = tmp.name
    tmp.close()

    return out, out_scaled, info, tmp_path


# ═══════════════════════════════════════════════════════════════
#  Gradio 界面
# ═══════════════════════════════════════════════════════════════

CUSTOM_CSS = """
.gradio-container {
    max-width: 1280px !important;
    margin: auto;
    font-family: 'Inter', 'Segoe UI', system-ui, sans-serif !important;
}
#hero {
    text-align: center;
    padding: 24px 0 12px;
}
#hero h1 {
    font-size: 2.4rem;
    font-weight: 900;
    background: linear-gradient(135deg, #7c3aed, #c026d3, #f43f5e);
    -webkit-background-clip: text;
    -webkit-text-fill-color: transparent;
    margin: 0;
    letter-spacing: -0.02em;
}
#hero p {
    color: #94a3b8;
    font-size: 0.95rem;
    margin-top: 4px;
}
#info-box textarea {
    font-family: 'Cascadia Code', 'Consolas', 'Fira Code', monospace !important;
    font-size: 0.85rem !important;
    line-height: 1.65 !important;
}
.section-label {
    font-weight: 700 !important;
    color: #a78bfa !important;
    font-size: 0.92rem !important;
}
"""


def build_ui():
    with gr.Blocks(title="Perfect Pixel v2") as demo:

        # ── Hero ──
        gr.HTML("""
        <div id="hero">
            <h1>✨ Perfect Pixel</h1>
            <p>AI 像素画 → 完美对齐 · 颜色精修 · 背景处理 · 一键导出</p>
        </div>
        """)

        with gr.Row(equal_height=False):
            # ═══════════ 左栏：上传 & 参数 ═══════════
            with gr.Column(scale=1, min_width=360):
                input_image = gr.Image(
                    label="📤 上传像素风格图片",
                    type="numpy",
                    sources=["upload", "clipboard"],
                    height=250,
                )

                # ── 主要设置 ──
                with gr.Group():
                    gr.Markdown("### ⚙️ 主要设置", elem_classes=["section-label"])
                    sample_method = gr.Dropdown(
                        ["center", "median", "majority"], value="center",
                        label="采样方法",
                        info="center=快速 | median=平滑 | majority=多数表决(最准)",
                    )
                    processing_order = gr.Dropdown(
                        ["先对齐再量化 (质量优先)", "先量化再对齐"],
                        value="先对齐再量化 (质量优先)",
                        label="处理顺序",
                        info="量化与对齐的先后顺序影响最终画面",
                    )
                    scale_factor = gr.Slider(
                        1, 32, 8, step=1,
                        label="放大倍数",
                        info="最近邻插值放大预览",
                    )

                # ── 颜色处理 ──
                with gr.Accordion("🎨 颜色处理", open=True):
                    max_colors = gr.Slider(
                        0, 2048, 0, step=1,
                        label="保留颜色数量",
                        info="0 = 不限制；自动选差异最大的 N 色",
                    )
                    color_space = gr.Dropdown(
                        ["RGB", "OKLab"],
                        value="RGB",
                        label="量化色彩空间",
                        info="OKLab = 感知均匀（推荐，颜色过渡更自然）",
                    )
                    enable_posterize = gr.Checkbox(False, label="启用色阶降低")
                    posterize_bits = gr.Slider(
                        1, 7, 5, step=1,
                        label="色阶位数",
                        info="每通道 bit 数，越低越复古 (5 ≈ 32级)",
                    )

                # ── 网格检测 ──
                with gr.Accordion("🔧 网格检测", open=False):
                    with gr.Row():
                        grid_w = gr.Number(0, label="网格宽", info="0=自动", precision=0, minimum=0, maximum=512)
                        grid_h = gr.Number(0, label="网格高", info="0=自动", precision=0, minimum=0, maximum=512)
                    min_size = gr.Slider(1.0, 20.0, 4.0, step=0.5, label="最小像素尺寸")
                    peak_width = gr.Slider(1, 20, 6, step=1, label="FFT 峰宽")
                    refine_intensity = gr.Slider(0.0, 1.0, 0.25, step=0.05,
                        label="网格修正强度", info="0~0.5 推荐")
                    fix_square = gr.Checkbox(True, label="强制正方形输出")
                    gr.Markdown("---")
                    enable_dominant = gr.Checkbox(False, label="启用主导色阈值采样")
                    dominant_threshold = gr.Slider(
                        0.1, 1.0, 0.5, step=0.05,
                        label="主导色阈值",
                        info="格子内最常见颜色占比 ≥ 此值时直接取该色",
                    )

                # ── 图像清理 ──
                with gr.Accordion("🧹 图像清理", open=False):
                    enable_morph = gr.Checkbox(False, label="形态学清理",
                        info="去除与周围完全不同的孤立杂色像素")
                    enable_aa = gr.Checkbox(False, label="锯齿清理",
                        info="去除微小色差的抗锯齿残留")
                    aa_threshold = gr.Slider(
                        5, 100, 30, step=1,
                        label="锯齿清理阈值",
                        info="色差 < 此值的过渡色将被归并",
                    )

                # ── 背景处理 ──
                with gr.Accordion("🎭 背景处理", open=False):
                    enable_bg = gr.Checkbox(False, label="去除背景")
                    bg_color = gr.ColorPicker(
                        value="#ffffff", label="背景颜色",
                        info="要去除的背景色",
                    )
                    bg_tolerance = gr.Slider(
                        0, 128, 30, step=1,
                        label="背景容差",
                        info="色差在此范围内的像素视为背景",
                    )
                    bg_transparent = gr.Checkbox(True,
                        label="替换为透明",
                        info="勾选=透明，取消=保持背景色",
                    )
                    gr.Markdown("---")
                    enable_alpha_bin = gr.Checkbox(False,
                        label="透明度二值化",
                        info="将半透明像素统一变为全透明或全不透明",
                    )
                    alpha_threshold = gr.Slider(
                        0, 255, 128, step=1,
                        label="透明度阈值",
                        info="≥ 阈值 → 255 (不透明)，< 阈值 → 0 (透明)",
                    )

                run_btn = gr.Button("🚀 开始处理", variant="primary", size="lg")

            # ═══════════ 右栏：输出 ═══════════
            with gr.Column(scale=2, min_width=500):
                with gr.Tabs():
                    with gr.Tab("🔍 放大预览"):
                        out_scaled = gr.Image(label="放大预览 · 最近邻插值", height=440)
                    with gr.Tab("🎯 原始尺寸"):
                        out_original = gr.Image(label="精修结果 · 原始像素尺寸", height=440)

                info_box = gr.Textbox(
                    label="📊 处理信息", lines=8,
                    interactive=False, elem_id="info-box",
                )
                download_file = gr.File(label="📦 下载打包 (ZIP)")

        # ── 绑定 ──
        all_inputs = [
            input_image,
            sample_method, processing_order, scale_factor,
            max_colors, color_space, enable_posterize, posterize_bits,
            grid_w, grid_h, min_size, peak_width, refine_intensity, fix_square,
            enable_dominant, dominant_threshold,
            enable_morph, enable_aa, aa_threshold,
            enable_bg, bg_color, bg_tolerance, bg_transparent,
            enable_alpha_bin, alpha_threshold,
        ]
        run_btn.click(
            fn=process_image,
            inputs=all_inputs,
            outputs=[out_original, out_scaled, info_box, download_file],
        )

        gr.HTML("""
        <div style="text-align:center; padding:18px 0 8px; color:#64748b; font-size:0.8rem;">
            Powered by
            <a href="https://github.com/theamusing/perfectPixel" target="_blank"
               style="color:#a78bfa; text-decoration:none;">perfectPixel</a>
            &nbsp;·&nbsp; Built with Gradio
        </div>
        """)

    return demo


# ═══════════════════════════════════════════════════════════════
if __name__ == "__main__":
    demo = build_ui()
    demo.launch(
        server_name="127.0.0.1",
        server_port=None,
        share=False,
        inbrowser=True,
        css=CUSTOM_CSS,
        theme=gr.themes.Soft(
            primary_hue="violet",
            secondary_hue="pink",
            neutral_hue="slate",
        ),
    )
