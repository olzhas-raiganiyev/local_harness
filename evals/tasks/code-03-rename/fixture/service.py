from api import getData


def total(source):
    return sum(getData(source)["items"])
