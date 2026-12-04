These models are the YuNet detector and SFace recognizer used by the ID Scanner project.

Install the Python runtime dependency with `python -m pip install -r backend/requirements-face.txt`.
The Node backend sends the ID and center camera image to `sface_worker.py` together. The worker loads YuNet and SFace once, aligns both faces, and returns the cosine similarity without saving either image or descriptor.

The models are from the OpenCV Zoo projects:

- YuNet: https://github.com/opencv/opencv_zoo/tree/main/models/face_detection_yunet
- SFace: https://github.com/opencv/opencv_zoo/tree/main/models/face_recognition_sface
