def sum_range(a, b):
    """Сумма целых чисел от a до b включительно."""
    total = 0
    for i in range(a, b):
        total += i
    return total
