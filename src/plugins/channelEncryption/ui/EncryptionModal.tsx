/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Flex } from "@components/Flex";
import { Margins } from "@components/margins";
import { generateChannelKey } from "@plugins/channelEncryption/crypto";
import { exportChannelKey, importChannelKey, removeChannelKey, setChannelKey } from "@plugins/channelEncryption/storage";
import { ChannelEncryptionKey } from "@plugins/channelEncryption/types";
import { copyWithToast } from "@utils/discord";
import { ModalCloseButton, ModalContent, ModalHeader, ModalRoot, ModalSize } from "@utils/modal";
import { Button, Forms, showToast, Text, TextInput, Toasts, useState } from "@webpack/common";

interface EncryptionModalProps {
    modalProps: any;
    channelId: string;
    canRotateKey: boolean;
    currentKey: ChannelEncryptionKey | null;
    onKeyChanged: (key: ChannelEncryptionKey | null) => void;
    onRotateKey: (newKey: ChannelEncryptionKey) => Promise<void>;
    onRequestKeyRotation: () => void;
}

const keyInputStyle = {
    width: "100%",
    maxWidth: "100%",
    boxSizing: "border-box" as const,
    fontFamily: "monospace",
    fontSize: "11px",
};

function formatDate(timestamp: number): string {
    return new Date(timestamp).toLocaleString();
}

export function EncryptionModal({
    modalProps,
    channelId,
    canRotateKey,
    currentKey: initialKey,
    onKeyChanged,
    onRotateKey,
    onRequestKeyRotation,
}: EncryptionModalProps) {
    const [currentKey, setCurrentKey] = useState<ChannelEncryptionKey | null>(initialKey);
    const [importBundle, setImportBundle] = useState("");
    const [importError, setImportError] = useState("");
    const [isWorking, setIsWorking] = useState(false);

    function applyKey(key: ChannelEncryptionKey | null) {
        setCurrentKey(key);
        onKeyChanged(key);
    }

    async function handleGenerateKey() {
        setIsWorking(true);

        try {
            const key = await generateChannelKey();
            const savedKey = await setChannelKey(channelId, key);
            applyKey(savedKey);
            showToast("Encryption is now enabled for this channel. Share the key bundle with anyone who should be able to decrypt messages.", Toasts.Type.SUCCESS);
        } catch (error) {
            showToast(`Could not generate a channel key: ${(error as Error).message}`, Toasts.Type.FAILURE);
        } finally {
            setIsWorking(false);
        }
    }

    async function handleRotateKey() {
        if (!canRotateKey || !currentKey) return;

        setIsWorking(true);
        try {
            const newKey = await generateChannelKey();
            await onRotateKey(newKey);
            applyKey(newKey);
            showToast("Channel key rotated. Everyone who should keep access needs the new key bundle.", Toasts.Type.SUCCESS);
        } catch (error) {
            showToast(`Key rotation failed: ${(error as Error).message}`, Toasts.Type.FAILURE);
        } finally {
            setIsWorking(false);
        }
    }

    async function handleImportKey() {
        setImportError("");
        setIsWorking(true);

        try {
            const key = await importChannelKey(importBundle, channelId);
            applyKey(key);
            setImportBundle("");
            showToast("Imported channel key. Encrypted messages in this channel can now be decrypted locally.", Toasts.Type.SUCCESS);
        } catch (error) {
            setImportError((error as Error).message);
        } finally {
            setIsWorking(false);
        }
    }

    async function handleRemoveKey() {
        setIsWorking(true);

        try {
            await removeChannelKey(channelId);
            applyKey(null);
            showToast("Removed the channel key. New messages will remain unencrypted until a key is generated or imported again.", Toasts.Type.SUCCESS);
        } catch (error) {
            showToast(`Could not remove the channel key: ${(error as Error).message}`, Toasts.Type.FAILURE);
        } finally {
            setIsWorking(false);
        }
    }

    const exportedBundle = currentKey ? exportChannelKey(currentKey) : null;
    const replacingExistingKey = Boolean(currentKey && importBundle.trim());

    return (
        <ModalRoot {...modalProps} size={ModalSize.MEDIUM}>
            <ModalHeader>
                <Text variant="heading-lg/semibold" style={{ flexGrow: 1 }}>
                    Channel Encryption
                </Text>
                <ModalCloseButton onClick={modalProps.onClose} />
            </ModalHeader>

            <ModalContent style={{ padding: "16px" }}>
                <Text variant="text-sm/normal" style={{ color: "var(--text-muted)" }}>
                    Messages are encrypted before they leave your client. Anyone without the same shared key only sees encrypted payloads.
                </Text>

                <div className={Margins.top16}>
                    <Forms.FormTitle>Current Channel Key</Forms.FormTitle>
                    {currentKey ? (
                        <>
                            <Text variant="text-md/normal">
                                Key fingerprint: <strong>{currentKey.id}</strong>
                            </Text>
                            <Text variant="text-sm/normal" style={{ color: "var(--text-muted)" }}>
                                Created: {formatDate(currentKey.createdAt)}
                                {currentKey.label ? ` - ${currentKey.label}` : ""}
                            </Text>
                        </>
                    ) : (
                        <Text variant="text-md/normal" style={{ color: "var(--text-muted)" }}>
                            No encryption key is currently active for this channel.
                        </Text>
                    )}
                </div>

                <div className={Margins.top16}>
                    <Forms.FormTitle>Key Management</Forms.FormTitle>
                    {canRotateKey ? (
                        <>
                            <Text variant="text-sm/normal" className={Margins.bottom8} style={{ color: "var(--text-muted)" }}>
                                Generate a key for this channel, or rotate the current one. Rotating re-encrypts your own editable encrypted messages with a new key and retires the old one.
                            </Text>
                            <Flex>
                                {!currentKey ? (
                                    <Button
                                        color={Button.Colors.GREEN}
                                        disabled={isWorking}
                                        onClick={handleGenerateKey}
                                    >
                                        Generate Key
                                    </Button>
                                ) : (
                                    <Button
                                        color={Button.Colors.PRIMARY}
                                        disabled={isWorking}
                                        onClick={handleRotateKey}
                                    >
                                        {isWorking ? "Rotating Key..." : "Rotate Key"}
                                    </Button>
                                )}
                                {currentKey && (
                                    <Button
                                        color={Button.Colors.RED}
                                        disabled={isWorking}
                                        onClick={handleRemoveKey}
                                        style={{ marginLeft: "8px" }}
                                    >
                                        Remove Key
                                    </Button>
                                )}
                            </Flex>
                        </>
                    ) : (
                        <>
                            <Text variant="text-sm/normal" className={Margins.bottom8} style={{ color: "var(--text-muted)" }}>
                                You can use the current key, but only members with channel management permission can rotate it here.
                            </Text>
                            <Button
                                color={Button.Colors.BRAND}
                                disabled={isWorking}
                                onClick={onRequestKeyRotation}
                            >
                                Request Key Rotation
                            </Button>
                        </>
                    )}
                </div>

                {exportedBundle && (
                    <div className={Margins.top16}>
                        <Forms.FormTitle>Share Key</Forms.FormTitle>
                        <Text variant="text-sm/normal" className={Margins.bottom8} style={{ color: "var(--text-muted)" }}>
                            Share this key bundle out-of-band with people who should be able to decrypt messages in this channel.
                        </Text>
                        <TextInput
                            value={exportedBundle}
                            editable={false}
                            style={keyInputStyle}
                        />
                        <Button className={Margins.top8} onClick={() => copyWithToast(exportedBundle, "Copied key bundle to your clipboard.")}>
                            Copy Key Bundle
                        </Button>
                    </div>
                )}

                <div className={Margins.top16}>
                    <Forms.FormTitle>Import Key</Forms.FormTitle>
                    <Text variant="text-sm/normal" className={Margins.bottom8} style={{ color: "var(--text-muted)" }}>
                        Paste a key bundle from someone you trust. Importing replaces the current key for this channel on this device.
                    </Text>
                    <TextInput
                        value={importBundle}
                        onChange={setImportBundle}
                        placeholder="Paste a key bundle"
                        style={keyInputStyle}
                    />
                    {replacingExistingKey && (
                        <Text variant="text-sm/normal" className={Margins.top8} style={{ color: "var(--text-warning)" }}>
                            Importing now will replace the key currently stored for this channel.
                        </Text>
                    )}
                    {importError && (
                        <Text variant="text-sm/normal" className={Margins.top8} style={{ color: "var(--text-danger)" }}>
                            {importError}
                        </Text>
                    )}
                    <Button
                        className={Margins.top8}
                        color={Button.Colors.GREEN}
                        disabled={isWorking || !importBundle.trim()}
                        onClick={handleImportKey}
                    >
                        Import Key
                    </Button>
                </div>
            </ModalContent>
        </ModalRoot>
    );
}
