import type { DesktopLook } from './bridge';

const COLORS: Record<keyof DesktopLook['colors'], string> = {
    canvas: 'bg-canvas',
    surface: 'bg-surface',
    raised: 'bg-raised',
    sunken: 'bg-sunken',
    borderSubtle: 'border-subtle',
    borderStrong: 'border-strong',
    borderFocus: 'border-focus',
    text: 'text-primary',
    textSecondary: 'text-secondary',
    textMuted: 'text-muted',
    accent: 'accent-500',
    accentHover: 'accent-hover',
    accentSoft: 'accent-soft',
    accentContrast: 'accent-contrast',
    warningSoft: 'warning-soft',
    warningText: 'warning-text',
    dangerText: 'danger-text',
};

export function lookVariables(look: DesktopLook): [string, string][] {
    const colors = Object.entries(COLORS).map(([name, token]): [string, string] => [token, look.colors[name as keyof DesktopLook['colors']]]);
    const button = Object.entries(look.button).flatMap(([name, color]): [string, string][] => color ? [[`button-${name}`, color]] : []);
    return [
        ...colors,
        ...button,
        ['shape-button', `${look.radii.button}px`],
        ['shape-field', `${look.radii.field}px`],
        ['radius-md', `${look.radii.callout}px`],
        ['radius-lg', `${look.radii.panel}px`],
    ];
}

export function isLight(color: string): boolean {
    const hex = color.match(/^#(..)(..)(..)/)?.slice(1).map(part => parseInt(part, 16));
    const [red, green, blue] = hex ?? color.match(/[\d.]+/g)?.map(Number) ?? [0, 0, 0];
    return (0.2126 * red + 0.7152 * green + 0.0722 * blue) / 255 > 0.5;
}
