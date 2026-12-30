<!-- Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0. -->

# patches/

`patch-package` patches for third-party dependencies. They are applied by the
`postinstall` hook (`package.json`) and re-applied inside the Docker builder,
which copies this directory before `npm ci` (`COPY ./patches ./patches`).

Keep this directory tracked even when there is no patch: removing it breaks the
Docker build, since the `COPY` above cannot resolve a path that does not exist.

The baileys-voip 0.1.3 patch disables the voice host's identity learning callback.
An offer must never update the shared LID map or migrate a Signal session. Keep
the normal Baileys identity discovery paths. Recheck this invariant and test
a first-time caller with permission before removing the patch on an upgrade.

The baileys patch, now on 7.3.1, brings two upstream fixes that no release has yet, taken from the upstream sources:

- WhiskeySockets/Baileys#3292: `newsletterFetchMessages` asks for the posts as WhatsApp Web does. Its changes to
  `newsletterMetadata` are left out.
- WhiskeySockets/Baileys#3257: catalogs and collections go over GraphQL HTTP. Its `getOrderDetails` change is left out.

It also makes `sendPresenceUpdate` write typing notices as WhatsApp Web does: to the LID when the local map knows it,
and without `from`. `test/integration/whatsapp-features.integration.test.ts` checks the stanzas. Keep this part on an
upgrade unless the new release does the same.

On top of upstream, marked `YapYeti` in the code: an answer without the expected catalog field is an error instead of an
empty catalog, and these requests do not follow redirects, since their body carries the token of the account.

It also makes a copy apart of the secret of each message that Baileys keeps in memory, the last 1024 of each connection.
Taken with `Buffer.from`, each 32 bytes kept a whole block that Node shares, of 64 KB since 24.18: up to 64 MB an
account. `test/unit/message-secret-memory.test.ts` covers it. Keep it on an upgrade until a release does the same.

It also adds up who got a status that goes in several sends with the same id, as the API sends it, ten people at a time.
Baileys 7.3.1 only answers a retry of those that it has written down, and each send wrote over the one before.
`test/unit/baileys-status-retry.test.ts` covers it. Keep it on an upgrade until a release does the same.

The `WA|...` token in it is the public one WhatsApp Web ships to every browser, not a secret of ours. The type
declarations are not patched, so `before` is missing from them. Remove the upstream part when upgrading to a release with
both fixes: `test/integration/whatsapp-features.integration.test.ts` covers them.

The query-string 7.1.3 patch, of one line, lets it load decode-uri-component 0.5.1, which has the fix of a security
notice and is an ES module. The client of S3 (`minio`) uses it to write addresses. `test/unit/s3-addresses.test.ts`
covers it. Remove it together with its override in `package.json`.

The jsonschema 1.5.0 patch, of one line, adds the errors of each item to the list instead of copying the list each time.
The errors are the same. Remove it when a release does the same.
