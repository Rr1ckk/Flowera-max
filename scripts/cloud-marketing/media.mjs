export const maxJpeg = 2 * 1024 * 1024;

export async function prepareStory(data) {
  const {default: sharp} = await import("sharp");
  const image = sharp(data, {limitInputPixels: 30_000_000, failOn: "warning"});
  const meta = await image.metadata();
  if (!["jpeg", "png"].includes(meta.format) || (meta.pages ?? 1) !== 1) throw new Error("Bad image");
  const canvas = image.rotate().flatten({background: "white"})
    .resize(1080, 1920, {fit: "contain", background: "white", kernel: "lanczos3"});
  for (const quality of [94, 91, 88, 85]) {
    const jpeg = await canvas.clone().jpeg({quality, mozjpeg: true, chromaSubsampling: "4:4:4"}).toBuffer();
    if (jpeg.length <= maxJpeg) return jpeg;
  }
  const jpeg = await canvas.clone().jpeg({quality:88,mozjpeg:true,chromaSubsampling:"4:2:0"}).toBuffer();
  if (jpeg.length <= maxJpeg) return jpeg;
  throw new Error("Image exceeds transport size at high quality");
}
