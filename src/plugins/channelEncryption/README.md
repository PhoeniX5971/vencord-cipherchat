# CipherChat

CipherChat is a Vencord plugin that adds a shared-key message encryption workflow for Discord channels.

- Generate a channel key.
- Share that key bundle out-of-band with people you trust.
- Messages are encrypted before they leave your client and decrypted locally for users with the same key.
- Rotate the key when channel membership changes.

This is a shared-key security layer. It does not claim to replace a formally audited end-to-end encryption protocol.
