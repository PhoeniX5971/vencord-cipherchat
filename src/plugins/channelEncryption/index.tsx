/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { ChatBarButton } from "@api/ChatButtons";
import { NavContextMenuPatchCallback } from "@api/ContextMenu";
import { updateMessage } from "@api/MessageUpdater";
import { decryptMessageContent, encryptMessageContent, isEncryptedMessage, parseEncryptedMessage } from "@plugins/channelEncryption/crypto";
import { getAllChannelKeys, getChannelKey, setChannelKey } from "@plugins/channelEncryption/storage";
import { ChannelEncryptionKey } from "@plugins/channelEncryption/types";
import { EncryptionModal } from "@plugins/channelEncryption/ui/EncryptionModal";
import { Devs } from "@utils/constants";
import { openModal } from "@utils/modal";
import definePlugin from "@utils/types";
import { Channel } from "@vencord/discord-types";
import { Constants, Menu, MessageActions, MessageStore, PermissionsBits, PermissionStore, React, RestAPI, showToast, Toasts, UserStore } from "@webpack/common";

const DECRYPTING_PLACEHOLDER = "\uD83D\uDD13 Decrypting secure message...";
const MAX_SENT_CACHE_ENTRIES = 100;

const keyCache = new Map<string, ChannelEncryptionKey>();
const sentCache = new Map<string, string>();
const decryptRuns = new Map<string, number>();
let decryptSequence = 0;

function rememberPlaintext(ciphertext: string, plaintext: string) {
    sentCache.delete(ciphertext);
    sentCache.set(ciphertext, plaintext);

    while (sentCache.size > MAX_SENT_CACHE_ENTRIES) {
        const oldestKey = sentCache.keys().next().value;
        if (!oldestKey) break;
        sentCache.delete(oldestKey);
    }
}

function messageHandle(channelId: string, messageId: string) {
    return `${channelId}:${messageId}`;
}

function canRotateKey(channel: Channel): boolean {
    if (!channel.guild_id) return true;
    return PermissionStore.can(PermissionsBits.MANAGE_CHANNELS, channel);
}

async function encryptOutgoing(channelId: string, content: string, action: "send" | "edit") {
    const key = keyCache.get(channelId);
    if (!key || !content) return null;

    try {
        const ciphertext = await encryptMessageContent(content, key);
        rememberPlaintext(ciphertext, content);
        return ciphertext;
    } catch (error) {
        showToast(
            `ChannelEncryption could not ${action === "send" ? "encrypt and send" : "encrypt and save"} your message: ${(error as Error).message}`,
            Toasts.Type.FAILURE
        );
        return false;
    }
}

async function tryDecrypt(channelId: string, messageId: string, content: string) {
    const key = keyCache.get(channelId);
    if (!key || !isEncryptedMessage(content)) return;

    const parsed = parseEncryptedMessage(content);
    if (!parsed || parsed.keyId !== key.id) return;

    const cachedPlaintext = sentCache.get(content);
    if (cachedPlaintext != null) {
        sentCache.delete(content);
        updateMessage(channelId, messageId, { content: cachedPlaintext });
        return;
    }

    const handle = messageHandle(channelId, messageId);
    const currentRun = ++decryptSequence;
    decryptRuns.set(handle, currentRun);
    updateMessage(channelId, messageId, { content: DECRYPTING_PLACEHOLDER });

    const plaintext = await decryptMessageContent(content, key);

    if (decryptRuns.get(handle) !== currentRun) return;
    decryptRuns.delete(handle);
    updateMessage(channelId, messageId, { content: plaintext ?? content });
}

function processLoadedMessages(channelId: string) {
    if (!keyCache.has(channelId)) return;

    const messages: any = MessageStore.getMessages(channelId);
    if (!messages?._array) return;

    for (const message of messages._array as Array<{ id: string; content: string; channel_id?: string; }>) {
        void tryDecrypt(message.channel_id ?? channelId, message.id, message.content);
    }
}

function openEncryptionSettings(channel: Channel, currentKey: ChannelEncryptionKey | null) {
    openModal(modalProps => (
        <EncryptionModal
            modalProps={modalProps}
            channelId={channel.id}
            canRotateKey={canRotateKey(channel)}
            currentKey={currentKey}
            onKeyChanged={key => {
                if (key) keyCache.set(channel.id, key);
                else keyCache.delete(channel.id);
            }}
            onRotateKey={newKey => rotateChannelKey(channel.id, newKey)}
            onRequestKeyRotation={() => {
                MessageActions.sendMessage(channel.id, {
                    content: "\uD83D\uDD12 Channel encryption key rotation requested. Someone with permission to manage this key should rotate it and share the new bundle.",
                    tts: false,
                    invalidEmojis: [],
                    validNonShortcutEmojis: [],
                });
                showToast("Sent a key rotation request in this channel.", Toasts.Type.SUCCESS);
            }}
        />
    ));
}

async function rotateChannelKey(channelId: string, newKey: ChannelEncryptionKey): Promise<void> {
    const oldKey = keyCache.get(channelId);
    if (!oldKey) {
        const savedKey = await setChannelKey(channelId, newKey);
        keyCache.set(channelId, savedKey);
        return;
    }

    const currentUser = UserStore.getCurrentUser();
    if (!currentUser) {
        throw new Error("Could not determine the current user.");
    }

    let before: string | undefined;
    let editedMessages = 0;

    while (true) {
        const query: Record<string, any> = { limit: 100 };
        if (before) query.before = before;

        let response: any;
        try {
            response = await RestAPI.get({
                url: Constants.Endpoints.MESSAGES(channelId),
                query,
            });
        } catch {
            break;
        }

        const messages: any[] = response?.body ?? [];
        if (messages.length === 0) break;

        for (const message of messages) {
            if (message.author?.id !== currentUser.id) continue;
            if (!isEncryptedMessage(message.content)) continue;

            const parsed = parseEncryptedMessage(message.content);
            if (!parsed || parsed.keyId !== oldKey.id) continue;

            const plaintext = await decryptMessageContent(message.content, oldKey);
            if (!plaintext) continue;

            const ciphertext = await encryptMessageContent(plaintext, newKey);

            try {
                await MessageActions.editMessage(channelId, message.id, { content: ciphertext });
                rememberPlaintext(ciphertext, plaintext);
                updateMessage(channelId, message.id, { content: plaintext });
                editedMessages++;
            } catch {
                // Discord only allows editing eligible messages. Skip any that cannot be rewritten.
            }

            if (editedMessages > 0 && editedMessages % 5 === 0) {
                await new Promise(resolve => setTimeout(resolve, 1000));
            }
        }

        before = messages[messages.length - 1]?.id;
        if (messages.length < 100) break;
    }

    const savedKey = await setChannelKey(channelId, newKey);
    keyCache.set(channelId, savedKey);
    showToast(`Rotated the channel key and re-encrypted ${editedMessages} of your messages. Share the new key bundle with trusted members.`, Toasts.Type.SUCCESS);
}

const messageContextMenuPatch: NavContextMenuPatchCallback = (children, { channel }: { channel: Channel; }) => {
    children.push(
        <Menu.MenuItem
            id="channel-encryption-open-settings"
            label="Open Encryption Settings"
            action={async () => openEncryptionSettings(channel, await getChannelKey(channel.id))}
        />
    );
};

function EncryptionStateIcon({ active }: { active: boolean; }) {
    return (
        <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
            {active ? (
                <>
                    <path
                        fill="var(--interactive-active)"
                        d="M17 10h-1V8a4 4 0 1 0-8 0v2H7a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7a2 2 0 0 0-2-2Zm-6 0V8a2 2 0 1 1 4 0v2h-4Z"
                    />
                    <path
                        fill="var(--background-primary)"
                        d="M12 13.25a1.75 1.75 0 0 1 1 3.18V18h-2v-1.57a1.75 1.75 0 0 1 1-3.18Z"
                    />
                </>
            ) : (
                <>
                    <path
                        fill="currentColor"
                        d="M17 10h-5V8a4 4 0 1 1 8 0h-2a2 2 0 1 0-4 0v2h3a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2h10Z"
                    />
                    <path
                        fill="var(--background-primary)"
                        d="M12 13.25a1.75 1.75 0 0 1 1 3.18V18h-2v-1.57a1.75 1.75 0 0 1 1-3.18Z"
                    />
                </>
            )}
        </svg>
    );
}

function ChannelEncryptionChatBarButton({ channel }: { channel: Channel; }) {
    const hasKey = keyCache.has(channel.id);

    return (
        <ChatBarButton
            tooltip={hasKey
                ? "Channel encryption is enabled here. Click to manage the key."
                : "Channel encryption is disabled here. Click to generate or import a key."}
            onClick={async () => openEncryptionSettings(channel, await getChannelKey(channel.id))}
        >
            <EncryptionStateIcon active={hasKey} />
        </ChatBarButton>
    );
}

export default definePlugin({
    name: "CipherChat",
    description: "Adds shared-key message encryption for channels where participants import the same channel key.",
    authors: [Devs.Phoenix],
    tags: ["security", "encryption"],
    requiresRestart: false,

    async start() {
        keyCache.clear();

        const allKeys = await getAllChannelKeys();
        for (const [channelId, key] of Object.entries(allKeys)) {
            keyCache.set(channelId, key);
        }
    },

    stop() {
        keyCache.clear();
        sentCache.clear();
        decryptRuns.clear();
    },

    async onBeforeMessageSend(channelId, message) {
        if (!message.content) return;

        const encrypted = await encryptOutgoing(channelId, message.content, "send");
        if (encrypted === false) return { cancel: true };
        if (encrypted) message.content = encrypted;
    },

    async onBeforeMessageEdit(channelId, _messageId, message) {
        if (!message.content) return;

        const encrypted = await encryptOutgoing(channelId, message.content, "edit");
        if (encrypted === false) return { cancel: true };
        if (encrypted) message.content = encrypted;
    },

    flux: {
        async MESSAGE_CREATE({ message }: { message: any; }) {
            if (!message?.content || !message?.channel_id) return;
            await tryDecrypt(message.channel_id, message.id, message.content);
        },

        async MESSAGE_UPDATE({ message }: { message: any; }) {
            if (!message?.content || !message?.channel_id) return;
            await tryDecrypt(message.channel_id, message.id, message.content);
        },

        CHANNEL_SELECT({ channelId }: { channelId: string; }) {
            if (channelId) processLoadedMessages(channelId);
        },

        LOAD_MESSAGES_SUCCESS({ channelId }: { channelId: string; }) {
            if (channelId) processLoadedMessages(channelId);
        },
    },

    contextMenus: {
        message: messageContextMenuPatch,
    },

    chatBarButton: {
        icon: () => <EncryptionStateIcon active={true} />,
        render: ChannelEncryptionChatBarButton,
    },
});
