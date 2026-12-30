import { expect } from './expect.mjs';

/**
 * Replaces a text field's text with the keyboard, as a person does: typed once, with a 40 ms key
 * delay on a page slowed 30 times. With `press`, that runs right after the last key, still slowed.
 * Without it, checks that the field holds every key and the focus: when these fields had a
 * `value`, UI Kit put older text back between keys and letters were lost.
 */
export async function typeFast(page, input, text, press) {
  await input.click();
  await input.press('ControlOrMeta+a');
  await input.press('Backspace');
  await expect(input).toHaveValue('');
  const devtools = await page.context().newCDPSession(page);
  await devtools.send('Emulation.setCPUThrottlingRate', { rate: 30 });
  try {
    await input.pressSequentially(text, { delay: 40 });
    await press?.();
  } finally {
    await devtools.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    await devtools.detach();
  }
  if (press) return;
  // Read once the last key's round trip has settled: right after typing, a late write isn't in yet.
  await page.waitForTimeout(500);
  expect(await input.inputValue(), 'the field holds every key typed').toBe(text);
  await expect(input).toBeFocused();
}
