# Welcome and sign-in

Choose **Sign in** to open the form. **Back to welcome** returns to the welcome screen. A public raw template is available without signing in. The account workspace opens after authentication and any required password change.

## Type and motion

The form pairs the greeting with the inputs on wide screens and stacks them on narrow screens. One of 50 localized greetings is selected on page load. The same choice survives typing, language changes and returning from Back. Session storage keeps only the previous public greeting key to avoid an immediate repeat.

Inter Variable supplies interface text. Overused Grotesk supplies the display type and the greeting. Chinese characters and emoji use device fonts. See the [font and effect licenses](../THIRD_PARTY_NOTICES.md).

CSS and native animation drive the reveal, logo and sign-in feedback. The sign-in rim is a lazy WebGL2 enhancement with a CSS fallback. Reduced motion, motion-off, a hidden tab, opening a dialog or leaving the welcome screen settles or stops the relevant animation. The form remains native.

## Check a change

Run the welcome, startup, sign-in effects and glass browser specs. Verify the 320 px layout, short landscape, all languages, keyboard focus, required password change and falling back from blocked effects. Use mock accounts for visual evidence.
