# Vencord-production

This repository is a Vencord fork used to develop and test a custom plugin named `CipherChat`.

`CipherChat` adds shared-key channel encryption on top of Vencord. It lets users:

- generate a channel key,
- share that key bundle with trusted participants,
- encrypt outgoing messages before they leave the client,
- decrypt matching messages locally,
- rotate keys when channel membership changes.

The long-term goal is to polish `CipherChat` into a production-ready Vencord plugin that can be proposed upstream on its own.

This repository is only for plugin development and testing.
All credit for the underlying Vencord project belongs to the Vencord team and contributors.
