// The Wallet row's two promises: the figure is money-standard two decimals and
// LABELLED (the bare figure beside "Generate more" is the bug this row fixed),
// and an unknown balance renders the row WITHOUT a figure — never "$0.00".

import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { formatBalance, WalletRow } from "./nav-wallet";
import { BILLING_PATH } from "@/lib/app-urls";

const classes = { rowClass: "row", railClass: "rail", idleClass: "idle", activeClass: "on" };

describe("formatBalance", () => {
  it("rounds sub-cent residue to two decimals and never drops the cents", () => {
    expect(formatBalance(4.2375)).toBe("$4.24");
    expect(formatBalance(0)).toBe("$0.00");
    expect(formatBalance(12)).toBe("$12.00");
  });
});

describe("WalletRow", () => {
  it("is a labelled door to the wallet page with the figure beside the label", () => {
    render(<WalletRow active={false} collapsed={false} balance={{ formatted: "$4.24", low: false }} {...classes} />);
    const link = screen.getByRole("link", { name: "Wallet — balance $4.24" });
    expect(link).toHaveAttribute("href", BILLING_PATH);
    expect(link).toHaveTextContent("Wallet");
    expect(link).toHaveTextContent("$4.24");
  });

  it("renders without a figure while the balance is unknown (rule 13)", () => {
    render(<WalletRow active={false} collapsed={false} balance={null} {...classes} />);
    const link = screen.getByRole("link", { name: "Wallet" });
    expect(link).toHaveTextContent(/^Wallet$/);
    expect(link.textContent).not.toContain("$");
  });

  it("collapsed: icon only, the balance rides in the tooltip", () => {
    render(<WalletRow active collapsed balance={{ formatted: "$4.24", low: false }} {...classes} />);
    const link = screen.getByRole("link", { name: "Wallet — balance $4.24" });
    expect(link).toHaveAttribute("title", "Wallet · $4.24");
    expect(link).toHaveAttribute("aria-current", "page");
    expect(link.textContent).toBe("");
  });
});
