/// <reference types="vitest/globals" />
import { useState } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SelectField } from "./select";

const OPTIONS = [
  { value: "", label: "None" },
  { value: "Accommodation", label: "Accommodation" },
  { value: "Museum", label: "Museum" },
];

function Harness({
  initial = "Museum",
  onChange = vi.fn(),
}: {
  initial?: string;
  onChange?: (v: string) => void;
}) {
  const [value, setValue] = useState(initial);
  return (
    <>
      <label htmlFor="cat">Category</label>
      <SelectField
        id="cat"
        value={value}
        options={OPTIONS}
        onValueChange={(v) => {
          setValue(v);
          onChange(v);
        }}
      />
    </>
  );
}

describe("SelectField", () => {
  it("is a combobox named by its <label> and shows the selected label", () => {
    render(<Harness />);
    const trigger = screen.getByRole("combobox", { name: "Category" });
    expect(trigger).toHaveTextContent("Museum");
  });

  it("puts the full selected label in a title so truncation is never silent", () => {
    render(<Harness initial="Accommodation" />);
    expect(screen.getByRole("combobox", { name: "Category" })).toHaveAttribute(
      "title",
      "Accommodation"
    );
  });

  it("truncates the visible value with an ellipsis instead of clipping", () => {
    render(<Harness initial="Accommodation" />);
    const trigger = screen.getByRole("combobox", { name: "Category" });
    const value = trigger.querySelector("[data-select-value]");
    expect(value).not.toBeNull();
    expect(value!.className).toContain("truncate");
  });

  it("selects an option with the pointer and reports its value", async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    await userEvent.click(screen.getByRole("combobox", { name: "Category" }));
    await userEvent.click(
      await screen.findByRole("option", { name: "Accommodation" })
    );
    expect(onChange).toHaveBeenCalledWith("Accommodation");
    expect(
      screen.getByRole("combobox", { name: "Category" })
    ).toHaveTextContent("Accommodation");
  });

  it("supports an empty-string option value (e.g. 'None')", async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    await userEvent.click(screen.getByRole("combobox", { name: "Category" }));
    await userEvent.click(await screen.findByRole("option", { name: "None" }));
    expect(onChange).toHaveBeenCalledWith("");
    expect(
      screen.getByRole("combobox", { name: "Category" })
    ).toHaveTextContent("None");
  });

  it("works from the keyboard", async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    const trigger = screen.getByRole("combobox", { name: "Category" });
    trigger.focus();
    await userEvent.keyboard("{Enter}");
    await screen.findByRole("listbox");
    await userEvent.keyboard("{ArrowUp}{Enter}");
    expect(onChange).toHaveBeenCalledWith("Accommodation");
  });
});
