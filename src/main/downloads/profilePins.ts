import { randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from 'node:crypto';
import { join } from 'node:path';
import type { PinAnswer } from '../../shared/bridge';
import { readJson, writeJson } from '../jsonFile';
import type { JsonValue } from '../values';
import { isFiniteNumber, isRecord } from '../values';

interface SavedPin {
    salt: string;
    hash: string;
    wrong: number;
    waitUntil: number;
}

const SLOW: ScryptOptions = { N: 2 ** 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 };
const HASH_BYTES = 32;
const TRIES = 5;
const WAITS_SECONDS = [60, 300, 900];

function hashOf(pin: string, salt: string): Promise<Buffer> {
    return new Promise((resolve, reject) => {
        scrypt(pin, Buffer.from(salt, 'hex'), HASH_BYTES, SLOW, (error, hash) => (error ? reject(error) : resolve(hash)));
    });
}

function pinsFrom(value: JsonValue): Map<string, SavedPin> {
    const pins = new Map<string, SavedPin>();
    if (!isRecord(value)) return pins;
    for (const [profileId, pin] of Object.entries(value)) {
        if (!isRecord(pin) || typeof pin.salt !== 'string' || typeof pin.hash !== 'string') continue;
        pins.set(profileId, { salt: pin.salt, hash: pin.hash, wrong: isFiniteNumber(pin.wrong) ? pin.wrong : 0, waitUntil: isFiniteNumber(pin.waitUntil) ? pin.waitUntil : 0 });
    }
    return pins;
}

export class ProfilePins {
    private readonly path: string;
    private readonly now: () => number;
    private readonly pins: Map<string, SavedPin>;

    constructor(folder: string, now: () => number = Date.now) {
        this.path = join(folder, 'pins.json');
        this.now = now;
        this.pins = readJson(this.path, pinsFrom, new Map<string, SavedPin>());
    }

    async remember(profileId: string, pin: string | null): Promise<void> {
        if (pin === null) {
            if (this.pins.delete(profileId)) this.write();
            return;
        }
        const salt = randomBytes(16).toString('hex');
        const hash = await hashOf(pin, salt);
        this.pins.set(profileId, { salt, hash: hash.toString('hex'), wrong: 0, waitUntil: 0 });
        this.write();
    }

    forgetAll(): void {
        this.pins.clear();
        this.write();
    }

    async check(profileId: string, pin: string): Promise<PinAnswer> {
        const saved = this.pins.get(profileId);
        if (!saved) return { kind: 'unknown' };
        const waitSeconds = Math.ceil((saved.waitUntil - this.now()) / 1000);
        if (waitSeconds > 0) return { kind: 'wait', waitSeconds: Math.min(waitSeconds, WAITS_SECONDS[WAITS_SECONDS.length - 1]) };
        saved.wrong += 1;
        const wait = saved.wrong % TRIES === 0 ? WAITS_SECONDS[Math.min(saved.wrong / TRIES, WAITS_SECONDS.length) - 1] : 0;
        saved.waitUntil = wait > 0 ? this.now() + wait * 1000 : 0;
        this.write();
        if (!timingSafeEqual(await hashOf(pin, saved.salt), Buffer.from(saved.hash, 'hex'))) return { kind: 'wrong', waitSeconds: wait };
        saved.wrong = 0;
        saved.waitUntil = 0;
        this.write();
        return { kind: 'right' };
    }

    private write(): void {
        writeJson(this.path, Object.fromEntries([...this.pins].map(([profileId, pin]) => [profileId, { ...pin }])));
    }
}
