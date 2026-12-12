import { afterEach, expect, it, vi } from "vitest";
import { convertPdfToImages } from "./pdf";

const getDocument = vi.hoisted(() => vi.fn());
vi.mock("pdfjs-dist", () => ({ version: "test", GlobalWorkerOptions: {}, getDocument }));
vi.mock("pdfjs-dist/build/pdf.worker?worker&url", () => ({ default: "pdf.worker.js" }));

afterEach(() => vi.restoreAllMocks());

it.each(["success", "load failure", "render failure"])("releases a PDF worker after %s", async (outcome) => {
    const destroy = vi.fn().mockRejectedValue(new Error("Cleanup failed"));
    const error = new Error("Conversion failed");
    const page = {
        getViewport: () => ({ height: 4, width: 4 }),
        render: () => ({ promise: outcome === "render failure" ? Promise.reject(error) : Promise.resolve() }),
    };
    vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue("data:image/png;base64,AA==");
    getDocument.mockReturnValueOnce({
        destroy,
        promise:
            outcome === "load failure" ? Promise.reject(error) : Promise.resolve({ numPages: 1, getPage: () => page }),
    });
    const result = convertPdfToImages(new ArrayBuffer(1));
    if (outcome === "success") await expect(result).resolves.toEqual(["data:image/png;base64,AA=="]);
    else await expect(result).rejects.toBe(error);
    expect(destroy).toHaveBeenCalledOnce();
});
