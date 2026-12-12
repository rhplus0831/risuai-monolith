import { getImageType } from "../imageType";

/**
 * Decodes input using its detected image MIME type (unknown bytes use application/octet-stream), then caps
 * the longer side at 3000 px while preserving aspect ratio. Prefers WebP at quality 0.75. If unsupported,
 * keeps the canvas PNG for formats with transparency and encodes JPEG inputs at quality 0.75.
 */
export async function doLossyCompression(imageData: Uint8Array): Promise<Buffer> {
    return new Promise((resolve, reject) => {
        const type = getImageType(imageData);
        const mimeType = type === "Unknown" ? "application/octet-stream" : `image/${type.toLowerCase()}`;
        const base64Image = `data:${mimeType};base64,` + Buffer.from(imageData).toString("base64");
        const image = new Image();
        image.onerror = () => reject(new Error("Unable to decode image"));
        image.onload = () => {
            try {
                const canvas = document.createElement("canvas");
                const context = canvas.getContext("2d");
                if (!context) {
                    throw new Error("Unable to get 2D context");
                }

                // Compute the new dimensions while maintaining aspect ratio
                let { width, height } = image;
                if (width > 3000 || height > 3000) {
                    const aspectRatio = width / height;
                    if (width > height) {
                        width = 3000;
                        height = Math.round(width / aspectRatio);
                    } else {
                        height = 3000;
                        width = Math.round(height * aspectRatio);
                    }
                }

                // Resize and draw the image to the canvas
                canvas.width = width;
                canvas.height = height;
                context.drawImage(image, 0, 0, width, height);

                // Try to convert to WebP
                let base64 = canvas.toDataURL("image/webp", 0.75);

                // An unsupported WebP encoder yields PNG. JPEG would flatten transparent pixels.
                if (!base64.startsWith("data:image/webp") && (type === "JPEG" || type === "Unknown")) {
                    base64 = canvas.toDataURL("image/jpeg", 0.75);
                }

                const array = Buffer.from(base64.split(",")[1], "base64");
                resolve(array);
            } catch (error) {
                reject(error);
            }
        };
        image.src = base64Image;
    });
}
