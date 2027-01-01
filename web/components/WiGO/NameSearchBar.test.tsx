import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  fireEvent,
  cleanup,
  render,
  screen,
  waitFor
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Fetch from "lib/cors-fetch";

import NameSearchBar from "./NameSearchBar";
afterEach(cleanup);

const { fromMock, selectMock, ilikeMock, orMock, limitMock } = vi.hoisted(() => {
  const limitMock = vi.fn();
  const orMock = vi.fn(() => ({
    limit: limitMock
  }));
  const ilikeMock = vi.fn(() => ({
    or: orMock
  }));
  const selectMock = vi.fn(() => ({
    ilike: ilikeMock
  }));
  const fromMock = vi.fn(() => ({
    select: selectMock
  }));

  return {
    fromMock,
    selectMock,
    ilikeMock,
    orMock,
    limitMock
  };
});

vi.mock("lib/supabase", () => ({
  default: {
    from: fromMock
  }
}));

vi.mock("lib/cors-fetch", () => ({
  default: vi.fn()
}));

function renderWithClient(ui: React.ReactElement) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false
      }
    }
  });

  return render(
    <QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>
  );
}

describe("NameSearchBar", () => {
  beforeEach(() => {
    fromMock.mockClear();
    selectMock.mockClear();
    ilikeMock.mockClear();
    orMock.mockClear();
    limitMock.mockReset();
    Element.prototype.scrollIntoView = vi.fn();
  });

  it("loads debounced results and selects a player with keyboard navigation", async () => {
    limitMock.mockResolvedValue({
      data: [
        {
          id: 1,
          fullName: "Jack Hughes",
          firstName: "Jack",
          lastName: "Hughes",
          position: "C",
          birthDate: "2001-05-14",
          birthCity: null,
          birthCountry: null,
          heightInCentimeters: 178,
          weightInKilograms: 80,
          image_url: "https://example.com/jack.png"
        }
      ],
      error: null
    });

    const onSelect = vi.fn();
    renderWithClient(<NameSearchBar onSelect={onSelect} />);

    const input = screen.getByPlaceholderText("Search player");
    fireEvent.change(input, { target: { value: "Jack" } });

    await new Promise((resolve) => setTimeout(resolve, 350));

    await waitFor(() => {
      expect(screen.getByText("Jack Hughes")).toBeTruthy();
    });

    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() => {
      expect(onSelect).toHaveBeenCalledWith(
        expect.objectContaining({ id: 1, fullName: "Jack Hughes" }),
        "https://example.com/jack.png"
      );
    });

    expect(screen.queryByText("Jack Hughes")).toBeNull();
    // Goalies are excluded at the source (A-05); unknown positions stay searchable.
    expect(orMock).toHaveBeenCalledWith("position.is.null,position.neq.G");
  });

  it("selects immediately without an image request or database update", async () => {
    limitMock.mockResolvedValue({ data: [{ id: 2, fullName: "Test Skater", image_url: null }], error: null });
    const onSelect = vi.fn();
    renderWithClient(<NameSearchBar onSelect={onSelect} />);
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "Test" } });
    fireEvent.mouseDown(await screen.findByRole("option"));
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ id: 2 }), "");
    expect(Fetch).not.toHaveBeenCalled();
    expect(fromMock).toHaveBeenCalledTimes(1);
  });

  it("hides old results immediately when the search text changes", async () => {
    limitMock.mockResolvedValue({ data: [{ id: 2, fullName: "Test Skater" }], error: null });
    renderWithClient(<NameSearchBar onSelect={vi.fn()} />);
    const input = screen.getByRole("combobox");
    fireEvent.change(input, { target: { value: "Test" } });
    await screen.findByRole("option");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.change(input, { target: { value: "Other" } });
    expect(screen.queryByRole("option")).toBeNull();
    expect(input.getAttribute("aria-activedescendant")).toBeNull();
  });

  it("surfaces plain-object database errors", async () => {
    limitMock.mockResolvedValue({ data: null, error: { message: "source failure", code: "XX000" } });
    renderWithClient(<NameSearchBar onSelect={vi.fn()} />);
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "Test" } });
    await screen.findByText("Failed to load players.");
  });
  it.each(["EscapePending", "EscapeOpen", "Outside", "Tab", "Blur", "EnterUnhighlighted"])(
    "restores committed name and never selects a different ID when dismissing: %s", async (method) => {
      limitMock.mockResolvedValue({ data: [{ id: 902, fullName: "Invented Second" }], error: null });
      const onSelect = vi.fn();
      const committed = { id: 901, fullName: "Invented First" } as React.ComponentProps<typeof NameSearchBar>["selectedPlayer"];
      renderWithClient(<><NameSearchBar selectedPlayer={committed} onSelect={onSelect} /><button>Outside target</button></>);
      const input = screen.getByRole("combobox") as HTMLInputElement;
      input.focus();
      expect(input.value).toBe("Invented First");
      fireEvent.change(input, { target: { value: "Second" } });
      if (method !== "EscapePending") await screen.findByRole("option");
      if (method === "Outside") fireEvent.mouseDown(screen.getByRole("button", { name: "Outside target" }));
      else if (method === "Blur") fireEvent.blur(input, { relatedTarget: screen.getByRole("button", { name: "Outside target" }) });
      else fireEvent.keyDown(input, { key: method.startsWith("Escape") ? "Escape" : method === "Tab" ? "Tab" : "Enter" });
      expect(input.value).toBe("Invented First");
      expect(onSelect).not.toHaveBeenCalled();
      expect(screen.queryByRole("option")).toBeNull();
      expect(input.getAttribute("aria-expanded")).toBe("false");
      if (method.startsWith("Escape") || method === "EnterUnhighlighted") expect(document.activeElement).toBe(input);
    }
  );

  it("keeps the original uncommitted first-search text when no player was selected", async () => {
    limitMock.mockResolvedValue({ data: [{ id: 902, fullName: "Invented Second" }], error: null });
    const onSelect = vi.fn();
    renderWithClient(<NameSearchBar onSelect={onSelect} />);
    const input = screen.getByRole("combobox") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "Second" } });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(input.value).toBe("Second");
    await screen.findByRole("option");
    fireEvent.keyDown(input, { key: "Escape" });
    expect(input.value).toBe("Second");
    expect(screen.queryByRole("option")).toBeNull();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("clears committed name when parent clears selection and accepts a new deep-linked identity", () => {
    const client = new QueryClient({defaultOptions:{queries:{retry:false}}});
    const onSelect = vi.fn();
    const view=(id:number|null)=> <QueryClientProvider client={client}><NameSearchBar selectedPlayer={id===null?null:({id,fullName:id===901?"Invented First":"Invented Second"} as React.ComponentProps<typeof NameSearchBar>["selectedPlayer"])} onSelect={onSelect}/></QueryClientProvider>;
    const {rerender}=render(view(901));const input=screen.getByRole("combobox") as HTMLInputElement;
    expect(input.value).toBe("Invented First");
    fireEvent.change(input,{target:{value:"Uncommitted"}});
    rerender(view(null));expect(input.value).toBe("");
    rerender(view(902));expect(input.value).toBe("Invented Second");
    fireEvent.change(input,{target:{value:"New draft"}});
    fireEvent.keyDown(input,{key:"Escape"});
    expect(input.value).toBe("Invented Second");expect(onSelect).not.toHaveBeenCalled();
  });

});
