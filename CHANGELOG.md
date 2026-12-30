# Changelog

## [0.10.2] - {PR_MERGE_DATE}

- Pane texts that were in Indonesian are now in English: **In use by <project>**, **Show beside**, and **Close slot**.
- A failed device-id lookup is no longer cached, so a phone that was offline when first asked can still be matched to its other transports later.
- Locks are per device: two projects can use two different emulators or Simulators at the same time, as before 0.10.0. The same device stays exclusive to one project, and a project can still hold at most two devices.
- A device another project holds stays in the device menu, marked **In use by <project>** and not clickable, including in a side-by-side slot.

## [0.10.1] - {PR_MERGE_DATE}

- A Wi-Fi phone whose mDNS name carries a ` (2)` suffix (a Bonjour name collision) showed in the device list but was disabled and could not be clicked: parsing `adb devices -l` split the serial on the space, so its state read as `(2)._adb-tls-connect._tcp` instead of `device`. Serials with spaces are now parsed whole, mDNS discovery and Wi-Fi name matching handle the suffix, and Run accepts such serials.

## [0.10.0] - {PR_MERGE_DATE}

- A project can use two devices at once, shown side by side with their own buttons: automatically when the project holds two, or with **Show beside** in the device menu.
- Turns between projects: two projects can use different physical phones at the same time, emulators and Simulators are used by one project at a time, and a third device for a project is refused. A phone connected over USB and Wi-Fi, or listed both by IP address and by its mDNS name, counts as one device and is shown once. Locks end on `release` or after 3 minutes without an action; a third device is refused, not queued.
- A device another project holds stays in the device menu, marked **In use by <project>**, and cannot be picked.
- Run keeps a job, log, Stop and hot reload per device, so two devices can run at once, and an app still running keeps its device lock. The Run panel is hidden while two devices are showing. Run works on Android phones and emulators only; it cannot run on an iOS Simulator yet.
- Agent actions without `device` use the device your project already holds, or the only free one. A name matching several devices is now an error, and `release` works for a disconnected device.
- **Restart adb** is always at the bottom of **Devices**, asks to confirm when it would disconnect a device or a Run, and holds other adb calls until the new server answers so they no longer race the restart.
- Agent `tap`, `swipe`, `type`, `key`, `install` and `launch` no longer hang after a `cd` out of the project folder: the agent session keeps its own device lock. A device busy with another project now fails after 60 seconds by default (was 10 minutes; `wait` still raises it), and adb, `simctl` and serve-sim calls that stop answering fail with a timeout message.

## [0.9.12] - {PR_MERGE_DATE}

- The agent `swipe` crash from assigning to a `const` (patched only in the installed copy) is now fixed in `src/` too, so reinstalling does not bring it back. Note: on Ghostex 14.3.0 the view only starts its server in Classic; in Ghostex Flow the server never starts (Ghostex bug, not this extension).

## [0.9.11] - {PR_MERGE_DATE}

- Dark surfaces (stage, header, status strip and Run panel) are now solid colors measured from the current Ghostex dark slate theme, so the view blends with the host window instead of showing as a dark neutral box; they do not follow later Ghostex theme changes. The floating device and ⋯ menus keep their frosted blur over the device, and the light palette is unchanged.

## [0.9.10] - {PR_MERGE_DATE}

- The stage behind the device gets the same frosted-glass treatment as the header, menus and status strip, so the whole view is one translucent surface instead of a near-black area around the device. The device frame and screen are unchanged.

## [0.9.9] - {PR_MERGE_DATE}

- The view background is transparent with frosted-glass panels (header, menus, Run panel and status strip use translucent surfaces with a blur), so the Ghostex theme and artwork behind the view show through instead of a flat fill. The light/dark palette still follows the system when the view is opaque, and the run log stays mostly opaque.

## [0.9.8] - {PR_MERGE_DATE}

- Device switcher: each running emulator or Simulator now has its own **Stop** button on its row in **Running**, so stopping no longer means hunting for it under **Start a device**. **Start a device** lists only devices that can be started; physical phones never show Stop.

## [0.9.7] - {PR_MERGE_DATE}

- Button redesign: the toolbar is one row again, with the device switcher followed by Back / Home / Recents / Rotate; the switcher menu lists running devices, starts and stops emulators and Simulators, refreshes, and holds Wi-Fi pairing.
- Frame and the input-latency bench moved into a ⋯ menu. Status messages and stream stats sit in a strip under the stage, and the Run panel keeps Run, Stop and hot reload one click away when collapsed, with the device named once.

## [0.9.6] - {PR_MERGE_DATE}

- Agent `install` and `launch` open the Mobile Pane view for real now: it appears beside the chat. They call gxserver's `openExtensionView` for the session the pane belongs to instead of `ghostex extensions open`, which only added a hidden background tab and left the view panel closed (or waited on an Open toast). Falls back to the CLI on older Ghostex.
- In a coordinator thread, the pane opens in the coordinator's chat (the one the user is watching); otherwise beside the calling session's chat.

## [0.9.5] - {PR_MERGE_DATE}

- **Run** panel: opens the current session's project automatically and follows it when the project changes, with a **Change** button to pick a custom folder (folders that aren't Flutter or Android projects fall back to the folder field with a short note).
- **Run** panel: added a **Hide** / **Show** button at its top edge so the device mirror gets full height while a project runs; the run and its log keep going while hidden, and the choice is remembered.
- Mac keyboard input now reaches the device after clicking anywhere in the pane (header, buttons, or screen), while the pane's own text fields still keep their keys.

## [0.9.4] - {PR_MERGE_DATE}

- Agent `install` and `launch` open the Mobile Pane view beside the agent's chat by themselves (Ghostex 12.3 or newer), so the user sees the phone without the skill having to ask. The `mobile-pane` skill now says so, and tells agents to run apps through these actions instead of `adb install` or `flutter run`.

## [0.9.3] - {PR_MERGE_DATE}

- Emulators and Simulators shut down by themselves when a project is done with them: after the agent's `release`, when a Run ends, or when the device's lock goes stale after 3 minutes without an action. A device another project is waiting for stays on and goes to that project. Real phones (USB or Wi-Fi) are never shut down.
- **Devices** has a switch, "Shut down emulators when a project is done", on by default.

## [0.9.2] - {PR_MERGE_DATE}

- One lock per device, so agents and the Run panel of different projects no longer tap, install or launch over each other. A call from another project waits for the first to finish (up to 10 minutes, then "device … is busy"), the Run panel log shows "Waiting for <project> to finish on <device>", and the lock frees itself after 3 minutes without an action. Agents of the same project share it.
- Agent CLI: new `release` action, and `devices` shows which project holds each device. The `mobile-pane` skill tells agents to call `release` when they finish testing.

## [0.9.1] - {PR_MERGE_DATE}

- The `mobile-pane` skill tells agents to open the Mobile Pane view beside their chat (`ghostex extensions open mobile-pane-plugin --background`, Ghostex 12.3 or newer) before they start testing on a device.

## [0.9.0] - {PR_MERGE_DATE}

- Initial release.
- Mirror and control Android phones and emulators (scrcpy-server 5.0.1, H.264) and iOS Simulators
  (serve-sim 0.1.49), in a device frame that fits the pane and follows rotation.
- Emulators started from **Devices** stream raw frames over the emulator's gRPC (about 60 fps).
- Run panel: pick a Flutter or Android Gradle project, select flavors or `.vscode/launch.json` presets, run on the selected Android device, view live logs, Stop, and Hot reload / restart for Flutter debug builds.
- Touch, drag, wheel, Option+drag pinch, keyboard and input methods, Cmd+A/C/X/Z/V, and the
  device clipboard back to the Mac.
- Devices panel: start and stop Android emulators (headless, Quick Boot) and iOS Simulators.
- One stream per device shared by every viewer; MJPEG or raw-frame fallback without an H.264 decoder.
- Bench: input → screen latency on the device itself.
- Android phones over Wi-Fi from **Devices**: pair with a QR or a 6-digit code, connect paired phones,
  and reconnect dropped ones by themselves, without Android Studio. A **Restart adb** button on the
  "No route to host" hint fixes an adb server started before Local Network was allowed.
- Agent CLI and `mobile-pane` skill: devices, screenshot, ui, tap, swipe, type, key, install, launch.
