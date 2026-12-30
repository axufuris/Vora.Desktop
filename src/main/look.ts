import type { DesktopLook } from '../shared/bridge';
import { readJson, writeJson } from './jsonFile';
import type { IpcValue } from './values';
import { isFiniteNumber, isRecord } from './values';

export const DEFAULT_CANVAS = '#08080b';

const COLOR = /^(#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})|rgba?\([0-9., ]{5,40}\))$/i;
const LARGEST_RADIUS = 9999;

const COLOR_NAMES: Record<keyof DesktopLook['colors'], true> = {
    canvas: true, surface: true, raised: true, sunken: true,
    borderSubtle: true, borderStrong: true, borderFocus: true,
    text: true, textSecondary: true, textMuted: true,
    accent: true, accentHover: true, accentSoft: true, accentContrast: true,
    warningSoft: true, warningText: true, dangerText: true,
};

function isColorName(name: string): name is keyof DesktopLook['colors'] {
    return name in COLOR_NAMES;
}

function colorFrom(value: IpcValue): string | undefined {
    return typeof value === 'string' && COLOR.test(value) ? value : undefined;
}

export function radiusFrom(value: IpcValue): number | undefined {
    return isFiniteNumber(value) && value >= 0 && value <= LARGEST_RADIUS ? value : undefined;
}

export function lookFrom(value: IpcValue): DesktopLook | null {
    if (!isRecord(value) || !isRecord(value.colors) || !isRecord(value.button) || !isRecord(value.radii)) return null;
    const colors: Partial<DesktopLook['colors']> = {};
    for (const name of Object.keys(COLOR_NAMES).filter(isColorName)) {
        const color = colorFrom(value.colors[name]);
        if (color === undefined) return null;
        colors[name] = color;
    }
    const button = radiusFrom(value.radii.button);
    const field = radiusFrom(value.radii.field);
    const callout = radiusFrom(value.radii.callout);
    const panel = radiusFrom(value.radii.panel);
    if (button === undefined || field === undefined || callout === undefined || panel === undefined) return null;
    const own: DesktopLook['button'] = {};
    for (const name of ['fill', 'text', 'border'] as const) {
        const color = colorFrom(value.button[name]);
        if (color !== undefined) own[name] = color;
    }
    return { colors: colors as DesktopLook['colors'], button: own, radii: { button, field, callout, panel } };
}

export class LookStore {
    private readonly path: string;
    private look: DesktopLook | null;

    constructor(path: string) {
        this.path = path;
        this.look = readJson(path, lookFrom, null);
    }

    get(): DesktopLook | null {
        return this.look;
    }

    set(look: DesktopLook): boolean {
        if (JSON.stringify(look) === JSON.stringify(this.look)) return false;
        this.look = look;
        writeJson(this.path, { colors: { ...look.colors }, button: { ...look.button }, radii: { ...look.radii } });
        return true;
    }
}
