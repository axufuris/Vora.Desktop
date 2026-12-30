import type { DesktopLook } from '../shared/bridge';
import { isLight, lookVariables } from '../shared/lookVariables';

export function applyLook(look: DesktopLook | null): void {
    if (!look) return;
    const { style } = document.documentElement;
    for (const [name, value] of lookVariables(look)) style.setProperty(`--vora-${name}`, value);
    style.colorScheme = isLight(look.colors.canvas) ? 'light' : 'dark';
}
