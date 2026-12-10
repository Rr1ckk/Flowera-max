"""Validate approved bytes and prepare VK's JPEG upload."""
from hashlib import sha256
from io import BytesIO

from PIL import Image, ImageOps


def validate_media(data, expected_sha):
    if not isinstance(data, bytes) or not 0 < len(data) <= 10 * 1024 * 1024:
        raise ValueError("Expected an image of at most 10 MiB")
    if sha256(data).hexdigest() != expected_sha:
        raise ValueError("Image SHA-256 mismatch")
    try:
        with Image.open(BytesIO(data), formats=("JPEG", "PNG")) as image:
            if image.width * image.height > 20_000_000 or getattr(image, "n_frames", 1) != 1:
                raise ValueError("Expected a single image of at most 20 megapixels")
            image.verify()
        with Image.open(BytesIO(data), formats=("JPEG", "PNG")) as image:
            image.load()
            if image.format == "JPEG":
                return data
            frame = ImageOps.exif_transpose(image).convert("RGBA")
            background = Image.new("RGB", frame.size, "white")
            background.paste(frame, mask=frame.getchannel("A"))
            output = BytesIO()
            background.save(output, format="JPEG", quality=92)
            upload = output.getvalue()
            if len(upload) > 10 * 1024 * 1024:
                raise ValueError("Converted JPEG exceeds 10 MiB")
            return upload
    except (OSError, SyntaxError, Image.DecompressionBombError) as error:
        raise ValueError("Invalid JPEG or PNG") from error
