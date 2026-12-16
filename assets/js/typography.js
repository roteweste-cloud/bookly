// Bookly – Zirkadianes Licht, OLED-Nacht, Cover-Aura & Lese-Profile

export const READING_PRESETS = {
    day: {
        label: 'Tag',
        reader_theme: 'paper',
        ink_color: 'ink',
        font_size: 19,
        line_height: 1.68,
        dimmer_level: 0,
        font_weight: 400,
    },
    bed: {
        label: 'Bett',
        reader_theme: 'oled',
        ink_color: 'sepia',
        font_size: 20,
        line_height: 1.75,
        dimmer_level: 0.22,
        font_weight: 400,
    },
    travel: {
        label: 'Unterwegs',
        reader_theme: 'warm',
        ink_color: 'ink',
        font_size: 21,
        line_height: 1.72,
        dimmer_level: 0,
        font_weight: 500,
    },
};

const DARK_THEMES = ['night', 'oled'];

/** Welches Lese-Profil gerade gilt, entscheidet allein das App-Design. */
export function resolveReaderSlot() {
    return document.documentElement.getAttribute('data-ui-theme') === 'dark' ? 'night' : 'day';
}

/** Im Dunkelmodus werden helle Buchseiten nie übernommen. */
export function themeForSlot(theme, slot) {
    if (slot !== 'night') return theme || 'paper';
    return DARK_THEMES.includes(theme) ? theme : 'night';
}

export function resolveReaderProfile(prefs) {
    const slot = resolveReaderSlot();
    return {
        slot,
        theme: themeForSlot(prefs[`reader_theme_${slot}`], slot),
        ink: prefs[`ink_color_${slot}`] || 'ink',
    };
}

/** Übernimmt das frühere gemeinsame Lese-Design in die getrennten Tag-/Nacht-Profile. */
export function migrateReaderPrefs(raw) {
    const { reader_theme: oldTheme, ink_color: oldInk, ...prefs } = raw || {};
    if (!prefs.reader_theme_day && (oldTheme === 'paper' || oldTheme === 'warm')) {
        prefs.reader_theme_day = oldTheme;
    }
    if (!prefs.reader_theme_night && DARK_THEMES.includes(oldTheme)) {
        prefs.reader_theme_night = oldTheme;
    }
    if (oldInk) {
        prefs.ink_color_day = prefs.ink_color_day || oldInk;
        prefs.ink_color_night = prefs.ink_color_night || oldInk;
    }
    return prefs;
}

export function themeBarMeta(effectiveTheme) {
    const map = {
        paper: ['#F5F1E8', false],
        warm: ['#EFE6D5', false],
        night: ['#171614', true],
        oled: ['#000000', true],
    };
    return map[effectiveTheme] || map.paper;
}

const auraCache = new Map();

function rgbToHsl(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    let h = 0, s = 0;
    const l = (max + min) / 2;
    if (max !== min) {
        const d = max - min;
        s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
        switch (max) {
            case r: h = ((g - b) / d + (g < b ? 6 : 0)) / 6; break;
            case g: h = ((b - r) / d + 2) / 6; break;
            case b: h = ((r - g) / d + 4) / 6; break;
        }
    }
    return [h * 360, s * 100, l * 100];
}

/**
 * Extrahiert einen gedämpften, buchwürdigen Akzentton aus dem Buchcover (Cover-Aura #17).
 */
export function extractCoverAura(coverUrl, isDark = false) {
    if (!coverUrl) return Promise.resolve(null);
    const cacheKey = `${coverUrl}|${isDark ? 'd' : 'l'}`;
    if (auraCache.has(cacheKey)) {
        return Promise.resolve(auraCache.get(cacheKey));
    }

    return new Promise((resolve) => {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => {
            try {
                const canvas = document.createElement('canvas');
                canvas.width = 24;
                canvas.height = 24;
                const ctx = canvas.getContext('2d', { willReadFrequently: true });
                ctx.drawImage(img, 0, 0, 24, 24);
                const data = ctx.getImageData(0, 0, 24, 24).data;

                let bestH = 18, bestS = 40, bestWeight = -1;
                for (let i = 0; i < data.length; i += 4) {
                    const a = data[i + 3];
                    if (a < 180) continue;
                    const [h, s, l] = rgbToHsl(data[i], data[i + 1], data[i + 2]);
                    if (l < 12 || l > 88 || s < 12) continue;
                    const weight = s * (1 - Math.abs(l - 48) / 55);
                    if (weight > bestWeight) {
                        bestWeight = weight;
                        bestH = h;
                        bestS = s;
                    }
                }
                const sat = Math.max(24, Math.min(52, Math.round(bestS * 0.72)));
                const light = isDark ? 62 : 38;
                const color = `hsl(${Math.round(bestH)}, ${sat}%, ${light}%)`;
                auraCache.set(cacheKey, color);
                resolve(color);
            } catch {
                resolve(null);
            }
        };
        img.onerror = () => resolve(null);
        img.src = coverUrl;
    });
}
