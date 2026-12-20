def parse_amount(s: str):
    """Сумма из выгрузки банка → float.

    Форматы: «1234.50», «1 234,50», «1 234,50» (неразрывный пробел U+00A0),
    «−12,00» (знак минус U+2212). Пустая строка → None.
    """
    s = s.strip()
    if not s:
        return None
    try:
        return float(s)
    except ValueError:
        return None
