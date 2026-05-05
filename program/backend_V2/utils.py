import cv2
import numpy as np

def crop_face(frame, box, margin=0):
    x1, y1, x2, y2 = box
    h, w, _ = frame.shape

    if margin > 0:
        dx = int((x2 - x1) * margin)
        dy = int((y2 - y1) * margin)
        x1 = max(0, x1 - dx)
        y1 = max(0, y1 - dy)
        x2 = min(w, x2 + dx)
        y2 = min(h, y2 + dy)

    return frame[y1:y2, x1:x2]

def draw_box(frame, box, label=""):
    x1, y1, x2, y2 = box
    cv2.rectangle(frame, (x1, y1), (x2, y2), (0, 255, 0), 2)
    if label:
        cv2.putText(frame, label, (x1, y1 - 10),
                    cv2.FONT_HERSHEY_SIMPLEX, 0.7, (0,255,0), 2)

def cosine_similarity(a, b):
    a = a / np.linalg.norm(a)
    b = b / np.linalg.norm(b)
    return np.dot(a, b)
