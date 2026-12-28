"""Read one bounded JPEG from stdin and emit a normalized SFace vector."""
import json
from pathlib import Path
import sys

import cv2
import numpy as np

models = Path(__file__).resolve().parent.parent / "models"
cv2.setNumThreads(1)
image = cv2.imdecode(np.frombuffer(sys.stdin.buffer.read(), np.uint8), cv2.IMREAD_COLOR)
if image is None or max(image.shape[:2]) > 640:
    sys.exit(2)
height, width = image.shape[:2]
detector = cv2.FaceDetectorYN.create(
    str(models / "face_detection_yunet_2023mar.onnx"), "", (width, height), 0.85
)
_, faces = detector.detect(image)
if faces is None or len(faces) == 0:
    sys.exit(3)
if "--presence" in sys.argv:
    print("true")
    sys.exit(0)
if len(faces) != 1 or min(faces[0][2:4]) < 60:
    sys.exit(2)
recognizer = cv2.FaceRecognizerSF.create(str(models / "face_recognition_sface_2021dec.onnx"), "")
vector = recognizer.feature(recognizer.alignCrop(image, faces[0])).flatten()
print(json.dumps((vector / np.linalg.norm(vector)).tolist(), allow_nan=False))
