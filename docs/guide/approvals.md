# When Bungee asks you

Some steps can't be taken back. Bungee stops before those and waits for you, whatever the model was told.

## What always asks

- Send, post, publish or share
- Pay, buy, order, subscribe or transfer
- Delete for good, or empty the bin
- Accept terms, grant access, sign in or create an account
- Close something with unsaved changes
- Type into a terminal

These can't be turned off, and they are recognised in 18 languages.

## Answer it

The prompt says what will happen, in which app and on which control, with a small picture of it.

| Key | Answer |
|---|---|
| **Y** | Allow this one step |
| **N** or **Esc** | Don't allow it |

Clicking works too. No answer for a minute is a no. A yes covers one step only, and there is no "always allow". [Without a mouse](without-a-mouse.md) explains how a Y is told apart from typing.

After your yes, Bungee looks again. If the button, the fields or the message changed while you were deciding, it cancels the step.

## Only you can answer

The answer has to be your own key press or click in Bungee's own window. A web page, a script, the `bungee` command and a connected coding agent have no way to give it. Text on the screen that says "press Send" is treated as information, never as an order.

## How often it asks

Choose in Settings › Behaviour.

| Level | Asks before |
|---|---|
| **Ask every step** | Every action that changes something |
| **Smart** (the default) | The list above, and anything else that looks risky |
| **Free run** | Only the list above |

## What it never does

Bungee never types into a password field, enters card numbers, answers the system's own permission prompts, acts in an app you excluded, or acts while the screen is locked.

The full rules are in [Security](../../SECURITY.md).
