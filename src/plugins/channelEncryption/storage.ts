/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import * as DataStore from "@api/DataStore";
import { computeKeyIdFromBase64, decodeBase64 } from "@plugins/channelEncryption/crypto";
import { ChannelEncryptionKey, SharedChannelKeyBundle } from "@plugins/channelEncryption/types";

const LEGACY_STORE_KEY = "Groot_Grove";
const STORE_KEY = "ChannelEncryption_Keys";
const MAX_LABEL_LENGTH = 120;

async function loadRawStore(): Promise<{ store: Record<string, unknown>; migratedFromLegacy: boolean; }> {
    const currentStore = await DataStore.get<Record<string, unknown>>(STORE_KEY);
    if (currentStore) {
        return {
            store: currentStore,
            migratedFromLegacy: false,
        };
    }

    return {
        store: await DataStore.get<Record<string, unknown>>(LEGACY_STORE_KEY) ?? {},
        migratedFromLegacy: true,
    };
}

async function saveStore(store: Record<string, ChannelEncryptionKey>): Promise<void> {
    await DataStore.set(STORE_KEY, store);
}

function normalizeLabel(value: unknown): string | undefined {
    if (typeof value !== "string") return void 0;

    const trimmed = value.trim();
    if (!trimmed) return void 0;
    if (trimmed.length > MAX_LABEL_LENGTH) {
        throw new Error(`Labels must be ${MAX_LABEL_LENGTH} characters or fewer.`);
    }

    return trimmed;
}

export async function normalizeChannelKey(input: unknown): Promise<ChannelEncryptionKey> {
    if (typeof input !== "object" || input === null) {
        throw new Error("Bundle does not contain a valid channel key.");
    }

    const candidate = input as Partial<ChannelEncryptionKey>;
    if (typeof candidate.id !== "string" || !/^[0-9a-f]{8}$/i.test(candidate.id)) {
        throw new Error("Bundle is missing a valid key fingerprint.");
    }

    if (typeof candidate.rawKey !== "string") {
        throw new Error("Bundle is missing key material.");
    }

    const raw = decodeBase64(candidate.rawKey);
    if (raw.length !== 32) {
        throw new Error("Bundle key material has the wrong length.");
    }

    if (typeof candidate.createdAt !== "number" || !Number.isFinite(candidate.createdAt) || candidate.createdAt <= 0) {
        throw new Error("Bundle is missing a valid creation time.");
    }

    const computedId = await computeKeyIdFromBase64(candidate.rawKey);
    if (computedId !== candidate.id.toLowerCase()) {
        throw new Error("Bundle fingerprint does not match its key material.");
    }

    return {
        id: computedId,
        rawKey: candidate.rawKey,
        createdAt: candidate.createdAt,
        label: normalizeLabel(candidate.label),
    };
}

export async function getAllChannelKeys(): Promise<Record<string, ChannelEncryptionKey>> {
    const { store: rawStore, migratedFromLegacy } = await loadRawStore();
    const cleanStore: Record<string, ChannelEncryptionKey> = {};
    let mutated = false;

    for (const [channelId, value] of Object.entries(rawStore)) {
        try {
            cleanStore[channelId] = await normalizeChannelKey(value);
        } catch {
            mutated = true;
        }
    }

    if (mutated || migratedFromLegacy || Object.keys(cleanStore).length !== Object.keys(rawStore).length) {
        await saveStore(cleanStore);
    }

    return cleanStore;
}

export async function getChannelKey(channelId: string): Promise<ChannelEncryptionKey | null> {
    const store = await getAllChannelKeys();
    return store[channelId] ?? null;
}

export async function setChannelKey(channelId: string, key: ChannelEncryptionKey): Promise<ChannelEncryptionKey> {
    const store = await getAllChannelKeys();
    const normalized = await normalizeChannelKey(key);
    store[channelId] = normalized;
    await saveStore(store);
    return normalized;
}

export async function removeChannelKey(channelId: string): Promise<void> {
    const store = await getAllChannelKeys();
    delete store[channelId];
    await saveStore(store);
}

export function exportChannelKey(key: ChannelEncryptionKey): string {
    const bundle: SharedChannelKeyBundle = {
        version: 1,
        key,
    };

    return btoa(JSON.stringify(bundle));
}

export async function parseChannelKeyBundle(bundle: string): Promise<ChannelEncryptionKey> {
    let parsed: unknown;

    try {
        parsed = JSON.parse(atob(bundle.trim()));
    } catch {
        throw new Error("Bundle could not be decoded. Make sure you pasted the full string.");
    }

    if (
        typeof parsed === "object"
        && parsed !== null
        && "version" in parsed
        && "key" in parsed
        && (parsed as SharedChannelKeyBundle).version === 1
    ) {
        return normalizeChannelKey((parsed as SharedChannelKeyBundle).key);
    }

    return normalizeChannelKey(parsed);
}

export async function importChannelKey(bundle: string, channelId: string): Promise<ChannelEncryptionKey> {
    const key = await parseChannelKeyBundle(bundle);
    return setChannelKey(channelId, key);
}
