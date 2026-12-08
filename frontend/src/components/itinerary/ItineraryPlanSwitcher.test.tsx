/// <reference types="vitest/globals" />
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ReadOnlyProvider } from "@/lib/read-only-context";
import { ItineraryPlanSwitcher } from "./ItineraryPlanSwitcher";

const day = {
  id: "day-1",
  date: "2026-06-01",
  sort_order: 0,
  created_at: null,
  options: [
    {
      id: "opt-1",
      option_index: 1,
      starting_city: null,
      ending_city: null,
      created_by: null,
      created_at: null,
      locations: [],
      routes: [],
    },
    {
      id: "opt-2",
      option_index: 2,
      starting_city: null,
      ending_city: null,
      created_by: "Rainy plan",
      created_at: null,
      locations: [],
      routes: [],
    },
  ],
};

function renderSwitcher(
  overrides: Partial<React.ComponentProps<typeof ItineraryPlanSwitcher>> = {},
  readOnly = false
) {
  const props = {
    day,
    currentOption: day.options[0],
    createOptionLoading: false,
    onSelectOption: vi.fn(),
    onCreateAlternative: vi.fn().mockResolvedValue("opt-3"),
    onDeleteOption: vi.fn(),
    onSaveOptionDetails: vi.fn(),
    ...overrides,
  };

  return {
    ...render(
      <ReadOnlyProvider value={readOnly}>
        <ItineraryPlanSwitcher {...props} />
      </ReadOnlyProvider>
    ),
    props,
  };
}

async function openPlanMenu() {
  const trigger = screen.getByRole("button", { name: /^main plan$/i });
  if (trigger.getAttribute("aria-expanded") !== "true") {
    await userEvent.click(trigger);
  }
}

describe("ItineraryPlanSwitcher", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("shows current plan on the dropdown trigger", () => {
    renderSwitcher();
    expect(
      screen.getByRole("button", { name: /^main plan$/i })
    ).toBeInTheDocument();
  });

  it("lists all plans as radio items in a labelled group", async () => {
    renderSwitcher();
    await openPlanMenu();
    const group = screen.getByRole("group", { name: /plans for this day/i });
    expect(
      within(group).getByRole("menuitemradio", { name: /main plan/i })
    ).toBeChecked();
    expect(
      within(group).getByRole("menuitemradio", { name: /rainy plan/i })
    ).not.toBeChecked();
  });

  it("selects another plan from the menu", async () => {
    const { props } = renderSwitcher();
    await openPlanMenu();
    await userEvent.click(
      screen.getByRole("menuitemradio", { name: /rainy plan/i })
    );
    expect(props.onSelectOption).toHaveBeenCalledWith("day-1", "opt-2");
  });

  it("trigger exposes menu semantics", async () => {
    renderSwitcher();
    const trigger = screen.getByRole("button", { name: /^main plan$/i });
    expect(trigger).toHaveAttribute("aria-haspopup", "menu");
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("menu")).toBeInTheDocument();
  });

  it("opening moves focus to the selected plan", async () => {
    renderSwitcher({ currentOption: day.options[1] });
    await userEvent.click(screen.getByRole("button", { name: /rainy plan/i }));
    await waitFor(() =>
      expect(
        screen.getByRole("menuitemradio", { name: /rainy plan/i })
      ).toHaveFocus()
    );
  });

  it("opening from the keyboard also focuses the selected plan", async () => {
    renderSwitcher({ currentOption: day.options[1] });
    screen.getByRole("button", { name: /rainy plan/i }).focus();
    await userEvent.keyboard("{Enter}");
    await waitFor(() =>
      expect(
        screen.getByRole("menuitemradio", { name: /rainy plan/i })
      ).toHaveFocus()
    );
  });

  it("ArrowDown moves focus but does NOT select (selection is a server write)", async () => {
    const { props } = renderSwitcher();
    await openPlanMenu();
    await waitFor(() =>
      expect(
        screen.getByRole("menuitemradio", { name: /main plan/i })
      ).toHaveFocus()
    );
    await userEvent.keyboard("{ArrowDown}");
    expect(
      screen.getByRole("menuitemradio", { name: /rainy plan/i })
    ).toHaveFocus();
    expect(props.onSelectOption).not.toHaveBeenCalled();
  });

  it("Enter on a focused plan selects it and closes the menu", async () => {
    const { props } = renderSwitcher();
    await openPlanMenu();
    await waitFor(() =>
      expect(
        screen.getByRole("menuitemradio", { name: /main plan/i })
      ).toHaveFocus()
    );
    await userEvent.keyboard("{ArrowDown}{Enter}");
    expect(props.onSelectOption).toHaveBeenCalledTimes(1);
    expect(props.onSelectOption).toHaveBeenCalledWith("day-1", "opt-2");
    await waitFor(() =>
      expect(screen.queryByRole("menu")).not.toBeInTheDocument()
    );
  });

  it("Space on a focused plan selects it", async () => {
    const { props } = renderSwitcher();
    await openPlanMenu();
    await waitFor(() =>
      expect(
        screen.getByRole("menuitemradio", { name: /main plan/i })
      ).toHaveFocus()
    );
    await userEvent.keyboard("{ArrowDown} ");
    expect(props.onSelectOption).toHaveBeenCalledWith("day-1", "opt-2");
  });

  it("re-selecting the current plan does not call onSelectOption", async () => {
    const { props } = renderSwitcher();
    await openPlanMenu();
    await userEvent.click(
      screen.getByRole("menuitemradio", { name: /main plan/i })
    );
    expect(props.onSelectOption).not.toHaveBeenCalled();
  });

  it("read-only: plans can be switched but there are no mutation items", async () => {
    const { props } = renderSwitcher({}, true);
    await openPlanMenu();
    expect(screen.queryByRole("menuitem")).not.toBeInTheDocument();
    expect(screen.queryByRole("separator")).not.toBeInTheDocument();
    await userEvent.click(
      screen.getByRole("menuitemradio", { name: /rainy plan/i })
    );
    expect(props.onSelectOption).toHaveBeenCalledWith("day-1", "opt-2");
  });

  it("Escape closes the menu and returns focus to the trigger", async () => {
    renderSwitcher();
    await openPlanMenu();
    await userEvent.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("menu")).not.toBeInTheDocument()
    );
    expect(screen.getByRole("button", { name: /^main plan$/i })).toHaveFocus();
  });

  it("creates a new plan with name and auto-selects it", async () => {
    const { props } = renderSwitcher();
    await openPlanMenu();
    await userEvent.click(screen.getByRole("menuitem", { name: /add plan/i }));
    await userEvent.type(
      screen.getByPlaceholderText(/new plan name/i),
      "Food plan"
    );
    await userEvent.click(screen.getByRole("button", { name: /^create$/i }));

    expect(props.onCreateAlternative).toHaveBeenCalledWith(
      "day-1",
      "Food plan"
    );

    await waitFor(() => {
      expect(props.onSelectOption).toHaveBeenCalledWith("day-1", "opt-3");
    });
  });

  it("creates a plan without a name when left empty", async () => {
    const { props } = renderSwitcher();
    await openPlanMenu();
    await userEvent.click(screen.getByRole("menuitem", { name: /add plan/i }));
    await userEvent.click(screen.getByRole("button", { name: /^create$/i }));

    expect(props.onCreateAlternative).toHaveBeenCalledWith("day-1", undefined);
  });

  it("creates a new plan when pressing Enter in the name field", async () => {
    const { props } = renderSwitcher();
    await openPlanMenu();
    await userEvent.click(screen.getByRole("menuitem", { name: /add plan/i }));
    await userEvent.type(
      screen.getByPlaceholderText(/new plan name/i),
      "Backup{enter}"
    );

    expect(props.onCreateAlternative).toHaveBeenCalledWith("day-1", "Backup");
    await waitFor(() => {
      expect(props.onSelectOption).toHaveBeenCalledWith("day-1", "opt-3");
    });
  });

  it("cancels adding a plan with escape or cancel button", async () => {
    const { props } = renderSwitcher();
    await openPlanMenu();
    await userEvent.click(screen.getByRole("menuitem", { name: /add plan/i }));
    expect(screen.getByPlaceholderText(/new plan name/i)).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: /cancel/i }));
    expect(
      screen.queryByPlaceholderText(/new plan name/i)
    ).not.toBeInTheDocument();
    expect(props.onCreateAlternative).not.toHaveBeenCalled();

    await openPlanMenu();
    await userEvent.click(screen.getByRole("menuitem", { name: /add plan/i }));
    await userEvent.keyboard("{Escape}");
    expect(
      screen.queryByPlaceholderText(/new plan name/i)
    ).not.toBeInTheDocument();
  });

  it("shows rename and delete in the plan dropdown", async () => {
    const singleDay = {
      ...day,
      options: [day.options[0]],
    };
    const { props } = renderSwitcher({ day: singleDay });

    // Open the plan dropdown (rename/delete are now inside it)
    await userEvent.click(screen.getByText("Main plan"));

    expect(
      screen.getByRole("menuitem", { name: /rename plan/i })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("menuitem", { name: /delete plan/i })
    ).toBeInTheDocument();
    expect(props.onSelectOption).not.toHaveBeenCalled();
  });

  it("renames the current plan from dropdown", async () => {
    const { props } = renderSwitcher({
      currentOption: day.options[1],
    });

    await userEvent.click(screen.getByText("Rainy plan"));
    await userEvent.click(
      screen.getByRole("menuitem", { name: /rename plan/i })
    );
    const input = screen.getByDisplayValue("Rainy plan");
    await userEvent.clear(input);
    await userEvent.type(input, "Transit backup");
    await userEvent.keyboard("{Enter}");

    expect(props.onSaveOptionDetails).toHaveBeenCalledWith("day-1", "opt-2", {
      created_by: "Transit backup",
    });
  });

  it("deletes a plan after confirmation", async () => {
    const { props } = renderSwitcher({
      currentOption: day.options[1],
    });

    await userEvent.click(screen.getByText("Rainy plan"));
    await userEvent.click(
      screen.getByRole("menuitem", { name: /delete plan/i })
    );
    const dialog = await screen.findByRole("dialog");
    await userEvent.click(
      within(dialog).getByRole("button", { name: /^delete$/i })
    );

    await waitFor(() => {
      expect(props.onDeleteOption).toHaveBeenCalledWith("day-1", "opt-2");
    });
  });

  it("Add plan closes the menu and focuses the name input", async () => {
    renderSwitcher();
    await openPlanMenu();
    await userEvent.click(screen.getByRole("menuitem", { name: /add plan/i }));
    await waitFor(() =>
      expect(screen.getByPlaceholderText(/new plan name/i)).toHaveFocus()
    );
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("Add plan works from the keyboard alone", async () => {
    const { props } = renderSwitcher();
    screen.getByRole("button", { name: /^main plan$/i }).focus();
    await userEvent.keyboard("{Enter}");
    // Focus starts on the selected plan; step down past the plans to "Add plan".
    await userEvent.keyboard("{ArrowDown}{ArrowDown}{Enter}");
    await waitFor(() =>
      expect(screen.getByPlaceholderText(/new plan name/i)).toHaveFocus()
    );
    await userEvent.keyboard("Keyboard plan{Enter}");
    expect(props.onCreateAlternative).toHaveBeenCalledWith(
      "day-1",
      "Keyboard plan"
    );
  });

  it("Escape while renaming cancels without saving", async () => {
    const { props } = renderSwitcher({ currentOption: day.options[1] });
    await userEvent.click(screen.getByText("Rainy plan"));
    await userEvent.click(
      screen.getByRole("menuitem", { name: /rename plan/i })
    );
    const input = await screen.findByDisplayValue("Rainy plan");
    await userEvent.clear(input);
    await userEvent.type(input, "Nope");
    await userEvent.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByDisplayValue("Nope")).not.toBeInTheDocument()
    );
    expect(props.onSaveOptionDetails).not.toHaveBeenCalled();
  });

  it("cancelling the delete confirmation does not delete", async () => {
    const { props } = renderSwitcher({ currentOption: day.options[1] });
    await userEvent.click(screen.getByText("Rainy plan"));
    await userEvent.click(
      screen.getByRole("menuitem", { name: /delete plan/i })
    );
    const dialog = await screen.findByRole("dialog");
    await userEvent.click(
      within(dialog).getByRole("button", { name: /cancel/i })
    );
    expect(props.onDeleteOption).not.toHaveBeenCalled();
  });
});
