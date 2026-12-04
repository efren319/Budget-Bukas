import json
import struct
import sys
from pathlib import Path

import cv2
import numpy as np


def reply(payload):
    sys.stdout.write(json.dumps(payload) + "\n")


def read_image_pair():
    # Match the Node header: ID length, camera length, then both byte buffers.
    stream = sys.stdin.buffer
    header = stream.read(8)
    if len(header) != 8:
        return None, None

    id_length, live_length = struct.unpack("<II", header)
    id_bytes = stream.read(id_length)
    live_bytes = stream.read(live_length)
    if len(id_bytes) != id_length or len(live_bytes) != live_length:
        return None, None
    return id_bytes, live_bytes


def decode_image(image_bytes, max_edge):
    image = cv2.imdecode(np.frombuffer(image_bytes, dtype=np.uint8), cv2.IMREAD_COLOR)
    if image is None:
        return None

    height, width = image.shape[:2]
    longest_edge = max(height, width)
    if longest_edge > max_edge:
        scale = max_edge / longest_edge
        image = cv2.resize(
            image,
            (int(width * scale), int(height * scale)),
            interpolation=cv2.INTER_AREA,
        )
    return image


def get_face_feature(image, detector, recognizer, is_live):
    height, width = image.shape[:2]
    detector.setInputSize((width, height))
    _, faces = detector.detect(image)
    if faces is None or len(faces) == 0:
        return None, "No clear face was detected. Use a brighter, closer photo and retry."
    if is_live and len(faces) != 1:
        return None, "Make sure only one face is visible in the camera frame."

    face = max(faces, key=lambda row: row[2] * row[3])
    if is_live:
        x, y, face_width, face_height = (float(value) for value in face[:4])
        if float(face[14]) < 0.86:
            return None, "Move slightly closer so your face is clear."
        face_ratio = face_width / width
        if face_ratio < 0.15:
            return None, "Move closer so your face is clear."
        if face_ratio > 0.70:
            return None, "Move slightly farther away and keep your whole face visible."

        center_x = (x + face_width / 2) / width
        center_y = (y + face_height / 2) / height
        if center_x < 0.25 or center_x > 0.75 or center_y < 0.18 or center_y > 0.82:
            return None, "Center your whole face inside the guide."

    aligned_face = recognizer.alignCrop(image, face)
    return recognizer.feature(aligned_face), None


def main():
    detector_path = Path(sys.argv[1])
    recognizer_path = Path(sys.argv[2])
    id_bytes, live_bytes = read_image_pair()
    if id_bytes is None or live_bytes is None:
        reply({"ok": False, "reason": "The ID or camera image could not be read."})
        return

    id_image = decode_image(id_bytes, 2000)
    live_image = decode_image(live_bytes, 1280)
    if id_image is None or live_image is None:
        reply({"ok": False, "reason": "The ID or camera image could not be read."})
        return

    detector = cv2.FaceDetectorYN_create(
        str(detector_path), "", (320, 320), 0.8, 0.3, 5000
    )
    recognizer = cv2.FaceRecognizerSF_create(str(recognizer_path), "")

    id_feature, reason = get_face_feature(id_image, detector, recognizer, is_live=False)
    if reason:
        reply({"ok": False, "reason": f"The ID photo: {reason}"})
        return

    live_feature, reason = get_face_feature(live_image, detector, recognizer, is_live=True)
    if reason:
        reply({"ok": False, "reason": f"The camera capture: {reason}"})
        return

    similarity = recognizer.match(
        id_feature,
        live_feature,
        cv2.FaceRecognizerSF_FR_COSINE,
    )
    reply({"ok": True, "similarity": float(similarity)})


if __name__ == "__main__":
    try:
        main()
    except Exception:
        reply({"ok": False, "reason": "Face processing failed. Please try again with a clear photo."})
