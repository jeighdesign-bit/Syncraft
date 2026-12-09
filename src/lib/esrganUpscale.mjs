export const ESRGAN_ENDPOINT = "fal-ai/esrgan";

export function esrganUpscaleInput(imageUrl, scale) {
  return {
    image_url: imageUrl,
    scale,
    model: "RealESRGAN_x4plus",
    output_format: "png",
  };
}
