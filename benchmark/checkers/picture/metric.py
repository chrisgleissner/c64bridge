"""Perceptual difference of two 320x200 RGB pictures: blur in linear light (the eye mixes neighbouring pixels), then CIELAB."""
import numpy as np


def linear(rgb):
    c = np.asarray(rgb, float) / 255
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def blur(a, sigma=1.0):
    k = np.exp(-0.5 * (np.arange(-3, 4) / sigma) ** 2)
    k /= k.sum()
    for axis in (0, 1):
        pad = [(3, 3) if i == axis else (0, 0) for i in range(3)]
        p = np.pad(a, pad, mode="edge")
        a = sum(k[i] * np.take(p, range(i, i + a.shape[axis]), axis=axis) for i in range(7))
    return a


def lab(lin):
    m = np.array([[0.4124564, 0.3575761, 0.1804375], [0.2126729, 0.7151522, 0.0721750], [0.0193339, 0.1191920, 0.9503041]])
    t = lin @ m.T / np.array([0.95047, 1.0, 1.08883])
    f = np.where(t > (6 / 29) ** 3, np.cbrt(t), t / (3 * (6 / 29) ** 2) + 4 / 29)
    return np.stack([116 * f[..., 1] - 16, 500 * (f[..., 0] - f[..., 1]), 200 * (f[..., 1] - f[..., 2])], axis=-1)


def error(picture_lin, shown_lin):
    """Mean CIE76 difference over all pixels; both arguments are linear light, 200x320x3."""
    return float(np.sqrt(((lab(blur(picture_lin)) - lab(blur(shown_lin))) ** 2).sum(-1)).mean())
