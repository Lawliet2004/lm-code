# Devices

Open the side panel and choose **Device** to see a phone beside your thread. LM Code uses the
developer tools you already have and looks for devices only while this panel is open or a model uses the device tools.

| Device | Needs | Can do |
| --- | --- | --- |
| Android phone | SDK Platform-Tools, and USB debugging turned on | Show, click, drag, type |
| Android emulator | The above, the Android Emulator, and an emulator made in Android Studio | The same, and start and turn off |
| iOS simulator | A Mac with Xcode | Show, start, turn off. Tap in the Simulator app |

LM Code finds the Android tools through `PATH`, `ANDROID_HOME`, `ANDROID_SDK_ROOT` or the usual
place of Android Studio.

- Type while the screen has the keyboard. Android's tool knows only English letters, numbers and signs.
- **Open an address** also works for `http://localhost:3000` on Android: LM Code forwards the port.
- **Add the screen to the message** attaches what you see, for the model to look at.
- The picture is a fast series of screenshots, not a video.
- Emulators that LM Code started end with LM Code.

## Let a model use a device

Turn on **Phones and emulators** under **Settings → Tools & permissions** or in the tools of a thread.
An API model can then list devices, take pictures, read the texts on an Android screen, tap, swipe,
type, press keys and open addresses. It is off at first, and each step follows the permission mode.
What password fields hold is never read. Connected agents bring their own tools and can use `adb`
themselves.

An organization that blocks computer control blocks this panel too.
