import api


def describe(source):
    data = api.getData(source)
    return f"{data['source']}: {len(data['items'])} items"
