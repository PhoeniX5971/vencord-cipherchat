/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { ChannelEncryptionKey } from "@plugins/channelEncryption/types";

const IV_LENGTH = 12;
const RAW_KEY_LENGTH = 32;

const LEGACY_ENCRYPTED_MESSAGE_PREFIX = "\uD83C\uDF31GROOT:";
const CURRENT_ENCRYPTED_MESSAGE_PREFIX = "\u2063";
const ENCRYPTED_MESSAGE_PREFIXES = [
    CURRENT_ENCRYPTED_MESSAGE_PREFIX,
    LEGACY_ENCRYPTED_MESSAGE_PREFIX,
];

export function isEncryptedMessage(content: string): boolean {
    return ENCRYPTED_MESSAGE_PREFIXES.some(prefix => content.startsWith(prefix));
}

export function parseEncryptedMessage(wire: string): { keyId: string; data: string; } | null {
    const prefix = ENCRYPTED_MESSAGE_PREFIXES.find(candidate => wire.startsWith(candidate));
    if (!prefix) return null;

    const rest = wire.slice(prefix.length);
    const colonIndex = rest.indexOf(":");
    if (colonIndex === -1) return null;

    return {
        keyId: rest.slice(0, colonIndex),
        data: rest.slice(colonIndex + 1),
    };
}

export function decodeBase64(base64: string): Uint8Array {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);

    for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
    }

    return bytes;
}

export function encodeBase64(bytes: Uint8Array): string {
    let binary = "";

    for (let offset = 0; offset < bytes.length; offset += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
    }

    return btoa(binary);
}

export async function computeKeyId(raw: Uint8Array): Promise<string> {
    const hash = await crypto.subtle.digest("SHA-256", raw as BufferSource);
    return Array.from(new Uint8Array(hash).slice(0, 4))
        .map(byte => byte.toString(16).padStart(2, "0"))
        .join("");
}

export async function computeKeyIdFromBase64(rawKey: string): Promise<string> {
    const raw = decodeBase64(rawKey);
    if (raw.length !== RAW_KEY_LENGTH) {
        throw new Error("Channel keys must be exactly 32 bytes.");
    }

    return computeKeyId(raw);
}

export async function generateChannelKey(label?: string): Promise<ChannelEncryptionKey> {
    const cryptoKey = await crypto.subtle.generateKey(
        { name: "AES-GCM", length: 256 },
        true,
        ["encrypt", "decrypt"]
    );
    const raw = new Uint8Array(await crypto.subtle.exportKey("raw", cryptoKey));

    return {
        id: await computeKeyId(raw),
        rawKey: encodeBase64(raw),
        createdAt: Date.now(),
        label: label?.trim() || void 0,
    };
}

async function importCryptoKey(entry: ChannelEncryptionKey): Promise<CryptoKey> {
    const raw = decodeBase64(entry.rawKey);

    if (raw.length !== RAW_KEY_LENGTH) {
        throw new Error("Channel key length is invalid.");
    }

    return crypto.subtle.importKey("raw", raw as BufferSource, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

export async function encryptMessageContent(plaintext: string, entry: ChannelEncryptionKey): Promise<string> {
    const cryptoKey = await importCryptoKey(entry);
    const iv = crypto.getRandomValues(new Uint8Array(IV_LENGTH));
    const encoded = new TextEncoder().encode(plaintext);
    const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, cryptoKey, encoded as BufferSource));

    const combined = new Uint8Array(iv.length + ciphertext.length);
    combined.set(iv);
    combined.set(ciphertext, iv.length);

    return `${CURRENT_ENCRYPTED_MESSAGE_PREFIX}${entry.id}:${encodeBase64(combined)}`;
}

export async function decryptMessageContent(wire: string, entry: ChannelEncryptionKey): Promise<string | null> {
    const parsed = parseEncryptedMessage(wire);
    if (!parsed || parsed.keyId !== entry.id) return null;

    try {
        const cryptoKey = await importCryptoKey(entry);
        const combined = decodeBase64(parsed.data);
        if (combined.length <= IV_LENGTH) return null;

        const iv = combined.slice(0, IV_LENGTH);
        const ciphertext = combined.slice(IV_LENGTH);
        const plaintext = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, cryptoKey, ciphertext);
        return new TextDecoder().decode(plaintext);
    } catch {
        return null;
    }
}
