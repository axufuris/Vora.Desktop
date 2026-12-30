import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DesktopLook } from '../shared/bridge';
import { isLight, lookVariables } from '../shared/lookVariables';
import { lookFrom, LookStore } from './look';

const look: DesktopLook = {
    colors: {
        canvas: '#1a0a0e', surface: '#2a1218', raised: '#3a1c24', sunken: '#0e0608',
        borderSubtle: 'rgba(254, 240, 138, 0.08)', borderStrong: 'rgba(254, 240, 138, 0.16)', borderFocus: '#fef08a',
        text: 'rgb(254, 249, 195)', textSecondary: '#fde68a', textMuted: '#a8a29e',
        accent: '#c2410c', accentHover: '#ea580c', accentSoft: 'rgba(194, 65, 12, 0.18)', accentContrast: '#1a0a0e',
        warningSoft: 'rgba(234, 179, 8, 0.16)', warningText: '#fde047', dangerText: '#fca5a5',
    },
    button: { fill: '#331122' },
    radii: { button: 9999, field: 10, callout: 10, panel: 14 },
};

describe('the look the web client sends', () => {
    it('is taken as sent, without what it left out', () => {
        expect(lookFrom({ ...look, colors: { ...look.colors }, button: { fill: '#331122', text: undefined }, radii: { ...look.radii } })).toEqual(look);
    });

    it.each([
        ['a missing color', { ...look.colors, accent: undefined }],
        ['css that is not a color', { ...look.colors, accent: 'url(https://example.com/x)' }],
        ['a color that closes the declaration', { ...look.colors, accent: 'rgba(1,2,3);}' }],
    ])('is refused with %s', (_name, colors) => {
        expect(lookFrom({ colors, button: {}, radii: { ...look.radii } })).toBeNull();
    });

    it('is refused with a corner that is not a size', () => {
        expect(lookFrom({ colors: { ...look.colors }, button: {}, radii: { ...look.radii, panel: -1 } })).toBeNull();
    });

    it('becomes the variables of the bundled pages', () => {
        const variables = new Map(lookVariables(look));
        expect(variables.get('accent-500')).toBe('#c2410c');
        expect(variables.get('button-fill')).toBe('#331122');
        expect(variables.has('button-text')).toBe(false);
        expect(variables.get('shape-button')).toBe('9999px');
    });

    it.each([['#1a0a0e', false], ['rgb(250, 250, 250)', true], ['rgb(8, 8, 11)', false]])('knows whether %s is light', (color, light) => {
        expect(isLight(color)).toBe(light);
    });
});

describe('the saved look', () => {
    let folder: string;
    beforeEach(() => { folder = mkdtempSync(join(tmpdir(), 'vora-look-')); });
    afterEach(() => rmSync(folder, { recursive: true, force: true }));

    it('is there at the next start, and is written only when it changes', () => {
        const path = join(folder, 'look.json');
        const store = new LookStore(path);
        expect(store.get()).toBeNull();
        expect(store.set(look)).toBe(true);
        expect(store.set(structuredClone(look))).toBe(false);
        expect(new LookStore(path).get()).toEqual(look);
    });

    it('is left out when the file was damaged', () => {
        const path = join(folder, 'look.json');
        writeFileSync(path, '{"colors":{}}', 'utf8');
        expect(new LookStore(path).get()).toBeNull();
    });
});
