import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

/**
 * Pick an option in a Radix-based `SelectField` (replaces
 * `userEvent.selectOptions`, which only works on native `<select>`).
 */
export async function chooseOption(trigger: HTMLElement, optionName: string) {
  await userEvent.click(trigger);
  await userEvent.click(
    await screen.findByRole("option", { name: optionName })
  );
}
