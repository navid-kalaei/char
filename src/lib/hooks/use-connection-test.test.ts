import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ConnectionSettings } from "@/lib/settings/settings";
import type { ProviderDef } from "@/lib/connection/providers";
import { useConnectionTest } from "@/lib/hooks/use-connection-test";

vi.mock("@/lib/api-client", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/api-client")>();
  return { ...actual, apiSend: vi.fn().mockResolvedValue({}) };
});
import { ApiError, apiSend } from "@/lib/api-client";
import { CONNECTION_TEST_API } from "@/lib/api-urls";
const apiSendMock = vi.mocked(apiSend);

afterEach(() => vi.clearAllMocks());

const provider = (over: Partial<ProviderDef> = {}) =>
  ({ id: "openai", label: "OpenAI", secretKey: "openai_api_key", listsModels: true, ...over }) as unknown as ProviderDef;
const form = (over: Partial<ConnectionSettings> = {}) =>
  ({ model: "x", customUrl: "", ...over }) as unknown as ConnectionSettings;

function setup(props: Partial<Parameters<typeof useConnectionTest>[0]> = {}) {
  const setApiKey = vi.fn();
  const setSavedKeys = vi.fn();
  const setModel = vi.fn();
  const clearSaved = vi.fn();
  const { result } = renderHook(() =>
    useConnectionTest({
      form: form(),
      apiKey: "",
      provider: provider(),
      hasSavedKey: false, // keeps the auto-load effect from firing unless a test opts in
      setApiKey,
      setSavedKeys,
      setModel,
      clearSaved,
      ...props,
    }),
  );
  return { result, setApiKey, setSavedKeys, setModel, clearSaved };
}

describe("useConnectionTest", () => {
  it("runTest success: stores models, auto-selects when the saved model is absent, reflects the masked key", async () => {
    apiSendMock.mockResolvedValue({ ok: true, models: [{ id: "m1" }, { id: "m2" }], listed: true });
    const h = setup({ apiKey: "sk-secret-123" }); // form.model "x" is not in the list

    await act(async () => {
      await h.result.current.runTest();
    });

    expect(h.clearSaved).toHaveBeenCalledOnce();
    expect(h.result.current.models).toEqual([{ id: "m1" }, { id: "m2" }]);
    expect(h.setModel).toHaveBeenCalledWith("m1");
    expect(h.result.current.test).toEqual({ kind: "ok", count: 2, listed: true });
    expect(h.setSavedKeys).toHaveBeenCalledOnce();
    expect(h.setApiKey).toHaveBeenCalledWith("");
  });

  it("runTest logical failure (ok:false) surfaces the server message", async () => {
    apiSendMock.mockResolvedValue({ ok: false, error: "bad key" });
    const h = setup({ apiKey: "sk" });

    await act(async () => {
      await h.result.current.runTest();
    });

    expect(h.result.current.test).toMatchObject({ kind: "error", message: "bad key" });
    expect(h.setModel).not.toHaveBeenCalled();
  });

  it("runTest maps an ApiError to its message", async () => {
    apiSendMock.mockRejectedValue(new ApiError(401, "unauthorized"));
    const h = setup({ apiKey: "sk" });

    await act(async () => {
      await h.result.current.runTest();
    });

    expect(h.result.current.test).toMatchObject({ kind: "error", message: "unauthorized" });
  });

  it("auto-loads the model list on mount when the provider lists models and a key is saved", async () => {
    apiSendMock.mockResolvedValue({ ok: true, models: [{ id: "a" }] });
    const h = setup({ hasSavedKey: true });

    await waitFor(() => expect(h.result.current.models).toEqual([{ id: "a" }]));
    expect(apiSendMock).toHaveBeenCalledWith(
      "POST",
      CONNECTION_TEST_API,
      expect.anything(),
      expect.anything(),
    );
  });
});
