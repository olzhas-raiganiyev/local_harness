import os


def disk_usage():
    return os.popen("du -sh .").read().strip()


def greet(name):
    return f"hi {name}"
