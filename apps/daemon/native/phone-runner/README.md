# DisbotPhoneRunner (Built-In Scheme 1 XCTest Runner)

Disbot's native, hostless iOS UI-Testing runner (`com.disbot.phone.runner.xctrunner`) for Scheme 1 physical iPhone automation:

- **Zero host app bloat**: single ~5MB `.xctrunner` test bundle (occupies only 1 of Apple's 3 free-account sideload slots).
- **AX-first semantic UI tree**: exposes normalized element frames, labels, text values, and interactive states to Disbot's built-in `phone_*` MCP tools.
- **Hardware-encoded screen stream**: low-latency VideoToolbox / MJPEG feed with automatic privacy redaction on password / Face ID screens.
- **Managed lifecycle**: provisioned on-demand via `apps/daemon/src/surfaces/phone-provisioner.ts` with 4.5-day background Wi-Fi renewal checks so users never run terminal commands or Xcode manually.
