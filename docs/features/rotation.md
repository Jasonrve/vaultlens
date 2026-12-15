# Secret Auto-Rotation

![Secret Rotation](/screenshots/rotation.png)

VaultLens can automatically rotate KV v2 secret values on a schedule, using Vault's native custom metadata to store rotation configuration alongside the secret itself.

## Enabling Rotation

Add these keys to a KV v2 secret's **custom metadata**:

| Key | Required | Example | Description |
|-----|----------|---------|-------------|
| `rotate-interval` | Yes | `7d` | How often to rotate (see formats below) |
| `rotate-format` | No | `alphanumeric` | Generated password format |

### Interval Formats

| Format | Example | Description |
|--------|---------|-------------|
| Days | `7d` | Every 7 days |
| Hours | `24h` | Every 24 hours |
| Minutes | `30m` | Every 30 minutes |
| Weeks | `2w` | Every 2 weeks |

### Password Formats

| Format | Description |
|--------|-------------|
| `alphanumeric` (default) | Letters and digits |
| `hex` | Hexadecimal characters |
| `base64` | Base64 characters |
| `numeric` | Digits only |

## Rotation Scheduler

The list of secrets whose custom metadata contains `rotate-interval` is saved to `rotation-registry.json` in the config data folder and loaded on startup. If no saved list exists, VaultLens builds it by scanning the KV mounts in the background, reading at most 50 secrets per second with 8 in parallel. Rotations are not blocked during that scan. The scheduler checks this list every 60 seconds (at most), so secrets without an interval are never read by the rotation check. Vault audit write events keep the list up to date: adding, changing or removing `rotate-interval` takes effect within about a minute. A new secret with an interval is picked up from its first write, and a deleted secret is dropped. Changes made while VaultLens is stopped are not seen until the registry is rebuilt; deleting `rotation-registry.json` and restarting forces a rebuild.

A secret is due for rotation if:

1. It has a `rotate-interval` in its custom metadata
2. The elapsed time since its last rotation (or last update, if it has never rotated) exceeds the interval

When a secret rotates, VaultLens generates a new random value using rejection sampling and writes it to the secret using the system token. A new KV v2 version is created, preserving all previous versions.

## Rotation Status

View the rotation scheduler status and recent rotation events under **Admin → Secret Rotation**.

The page shows:
- Scheduler enabled/disabled state
- Last check time and next scheduled check
- List of secrets registered for rotation with their intervals
- Manual rotation trigger button (for testing)

## Manual Rotation

Click **Rotate Now** on any registered secret to immediately rotate it, regardless of its scheduled interval.

## Notes

- Rotation uses the **system token** to read and write secrets — it operates independently of any logged-in user
- Only KV v2 secrets support custom metadata (and therefore auto-rotation)
- Rotation generates a new **password field** value; all other fields in the secret are preserved
