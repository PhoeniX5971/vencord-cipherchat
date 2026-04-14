/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

export interface ChannelEncryptionKey {
    id: string;
    rawKey: string;
    createdAt: number;
    label?: string;
}

export interface SharedChannelKeyBundle {
    version: 1;
    key: ChannelEncryptionKey;
}
