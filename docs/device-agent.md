# MacroDroid device agent

The device agent is a MacroDroid macro that pairs one Android phone with one Remote Control account and polls only that phone's command queue.

## Pairing and operation

1. Sign in to the dashboard and generate a one-time pairing code.
2. Import the **Remote Control — Device Agent** macro on the Android phone.
3. Enable the macro. On first enable, it asks for the one-time code and claims it through the API.
4. The macro stores the returned device token in its local MacroDroid variable. The API stores only a SHA-256 hash of that token.
5. Every 30 seconds, the macro checks in and requests at most one command for its device. It executes supported actions and posts a result.

The API reclaims a delivered command after two minutes if no result arrives. Most supported commands are idempotent settings changes; avoid using retries for future non-idempotent actions without an idempotency strategy.

## Supported command allowlist

- Wi-Fi on/off/toggle
- Mobile data on/off
- Bluetooth on/off
- Hotspot on/off
- Flashlight on/off
- Volume max
- DND off / total silence
- Screen on/off
- Home screen and Back navigation
- Stop active media playback
- Private DNS provider (dns_set)

DNS is the only operation that uses root shell. The API validates and normalizes the hostname before it is queued. No arbitrary shell text is accepted.

## Security and limitations

- Device tokens are unique per device, sent only over HTTPS, and never returned after pairing.
- The macro's token is held in a MacroDroid local variable, inside MacroDroid's app-private storage. This is app-sandbox storage, not hardware-backed secret storage. Do not export or share a paired macro; import the unpaired macro separately on each phone.
- If the pairing prompt is cancelled or the code expires, disable and re-enable the macro to retry.
- To pair again after revoking a phone, clear the macro's api_token and device_id variables, then re-enable it with a fresh code.
- MacroDroid must be allowed to run in the background. Disable battery optimisation for MacroDroid if Android suspends its interval trigger.
- Mobile data control requires root, ADB hack permission, Shizuku, or the configured MacroDroid fallback. DNS requires root.
- A command can be marked failed if the phone lacks the permission/mechanism required by its action. Verify the actual phone state after the first test.