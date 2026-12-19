import os


def list_files(path="."):
    return sorted(os.listdir(path))
