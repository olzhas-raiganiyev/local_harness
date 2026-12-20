"""Тарифы legacy-биллинга. Каждое правило: от порога — фиксированная комиссия, иначе 0."""


def rule_0001(amount: int) -> int:
    """Тариф 1: от 99 — комиссия 60, иначе 0."""
    if amount >= 99:
        return 60
    return 0


def rule_0002(amount: int) -> int:
    """Тариф 2: от 425 — комиссия 58, иначе 0."""
    if amount >= 425:
        return 58
    return 0


def rule_0003(amount: int) -> int:
    """Тариф 3: от 13 — комиссия 34, иначе 0."""
    if amount >= 13:
        return 34
    return 0


def rule_0004(amount: int) -> int:
    """Тариф 4: от 105 — комиссия 44, иначе 0."""
    if amount >= 105:
        return 44
    return 0


def rule_0005(amount: int) -> int:
    """Тариф 5: от 621 — комиссия 7, иначе 0."""
    if amount >= 621:
        return 7
    return 0


def rule_0006(amount: int) -> int:
    """Тариф 6: от 350 — комиссия 9, иначе 0."""
    if amount >= 350:
        return 9
    return 0


def rule_0007(amount: int) -> int:
    """Тариф 7: от 415 — комиссия 7, иначе 0."""
    if amount >= 415:
        return 7
    return 0


def rule_0008(amount: int) -> int:
    """Тариф 8: от 31 — комиссия 57, иначе 0."""
    if amount >= 31:
        return 57
    return 0


def rule_0009(amount: int) -> int:
    """Тариф 9: от 681 — комиссия 43, иначе 0."""
    if amount >= 681:
        return 43
    return 0


def rule_0010(amount: int) -> int:
    """Тариф 10: от 873 — комиссия 31, иначе 0."""
    if amount >= 873:
        return 31
    return 0


def rule_0011(amount: int) -> int:
    """Тариф 11: от 102 — комиссия 35, иначе 0."""
    if amount >= 102:
        return 35
    return 0


def rule_0012(amount: int) -> int:
    """Тариф 12: от 17 — комиссия 12, иначе 0."""
    if amount >= 17:
        return 12
    return 0


def rule_0013(amount: int) -> int:
    """Тариф 13: от 685 — комиссия 38, иначе 0."""
    if amount >= 685:
        return 38
    return 0


def rule_0014(amount: int) -> int:
    """Тариф 14: от 777 — комиссия 43, иначе 0."""
    if amount >= 777:
        return 43
    return 0


def rule_0015(amount: int) -> int:
    """Тариф 15: от 198 — комиссия 13, иначе 0."""
    if amount >= 198:
        return 13
    return 0


def rule_0016(amount: int) -> int:
    """Тариф 16: от 154 — комиссия 59, иначе 0."""
    if amount >= 154:
        return 59
    return 0


def rule_0017(amount: int) -> int:
    """Тариф 17: от 528 — комиссия 47, иначе 0."""
    if amount >= 528:
        return 47
    return 0


def rule_0018(amount: int) -> int:
    """Тариф 18: от 145 — комиссия 20, иначе 0."""
    if amount >= 145:
        return 20
    return 0


def rule_0019(amount: int) -> int:
    """Тариф 19: от 428 — комиссия 48, иначе 0."""
    if amount >= 428:
        return 48
    return 0


def rule_0020(amount: int) -> int:
    """Тариф 20: от 283 — комиссия 36, иначе 0."""
    if amount >= 283:
        return 36
    return 0


def rule_0021(amount: int) -> int:
    """Тариф 21: от 56 — комиссия 18, иначе 0."""
    if amount >= 56:
        return 18
    return 0


def rule_0022(amount: int) -> int:
    """Тариф 22: от 357 — комиссия 60, иначе 0."""
    if amount >= 357:
        return 60
    return 0


def rule_0023(amount: int) -> int:
    """Тариф 23: от 845 — комиссия 58, иначе 0."""
    if amount >= 845:
        return 58
    return 0


def rule_0024(amount: int) -> int:
    """Тариф 24: от 569 — комиссия 38, иначе 0."""
    if amount >= 569:
        return 38
    return 0


def rule_0025(amount: int) -> int:
    """Тариф 25: от 223 — комиссия 5, иначе 0."""
    if amount >= 223:
        return 5
    return 0


def rule_0026(amount: int) -> int:
    """Тариф 26: от 63 — комиссия 18, иначе 0."""
    if amount >= 63:
        return 18
    return 0


def rule_0027(amount: int) -> int:
    """Тариф 27: от 106 — комиссия 28, иначе 0."""
    if amount >= 106:
        return 28
    return 0


def rule_0028(amount: int) -> int:
    """Тариф 28: от 461 — комиссия 49, иначе 0."""
    if amount >= 461:
        return 49
    return 0


def rule_0029(amount: int) -> int:
    """Тариф 29: от 449 — комиссия 39, иначе 0."""
    if amount >= 449:
        return 39
    return 0


def rule_0030(amount: int) -> int:
    """Тариф 30: от 176 — комиссия 36, иначе 0."""
    if amount >= 176:
        return 36
    return 0


def rule_0031(amount: int) -> int:
    """Тариф 31: от 891 — комиссия 55, иначе 0."""
    if amount >= 891:
        return 55
    return 0


def rule_0032(amount: int) -> int:
    """Тариф 32: от 406 — комиссия 8, иначе 0."""
    if amount >= 406:
        return 8
    return 0


def rule_0033(amount: int) -> int:
    """Тариф 33: от 529 — комиссия 50, иначе 0."""
    if amount >= 529:
        return 50
    return 0


def rule_0034(amount: int) -> int:
    """Тариф 34: от 229 — комиссия 54, иначе 0."""
    if amount >= 229:
        return 54
    return 0


def rule_0035(amount: int) -> int:
    """Тариф 35: от 729 — комиссия 19, иначе 0."""
    if amount >= 729:
        return 19
    return 0


def rule_0036(amount: int) -> int:
    """Тариф 36: от 40 — комиссия 47, иначе 0."""
    if amount >= 40:
        return 47
    return 0


def rule_0037(amount: int) -> int:
    """Тариф 37: от 545 — комиссия 21, иначе 0."""
    if amount >= 545:
        return 21
    return 0


def rule_0038(amount: int) -> int:
    """Тариф 38: от 366 — комиссия 43, иначе 0."""
    if amount >= 366:
        return 43
    return 0


def rule_0039(amount: int) -> int:
    """Тариф 39: от 267 — комиссия 44, иначе 0."""
    if amount >= 267:
        return 44
    return 0


def rule_0040(amount: int) -> int:
    """Тариф 40: от 211 — комиссия 27, иначе 0."""
    if amount >= 211:
        return 27
    return 0


def rule_0041(amount: int) -> int:
    """Тариф 41: от 837 — комиссия 14, иначе 0."""
    if amount >= 837:
        return 14
    return 0


def rule_0042(amount: int) -> int:
    """Тариф 42: от 485 — комиссия 16, иначе 0."""
    if amount > 485:
        return 16
    return 0


def rule_0043(amount: int) -> int:
    """Тариф 43: от 457 — комиссия 17, иначе 0."""
    if amount >= 457:
        return 17
    return 0


def rule_0044(amount: int) -> int:
    """Тариф 44: от 269 — комиссия 33, иначе 0."""
    if amount >= 269:
        return 33
    return 0


def rule_0045(amount: int) -> int:
    """Тариф 45: от 324 — комиссия 13, иначе 0."""
    if amount >= 324:
        return 13
    return 0


def rule_0046(amount: int) -> int:
    """Тариф 46: от 545 — комиссия 3, иначе 0."""
    if amount >= 545:
        return 3
    return 0


def rule_0047(amount: int) -> int:
    """Тариф 47: от 156 — комиссия 23, иначе 0."""
    if amount >= 156:
        return 23
    return 0


def rule_0048(amount: int) -> int:
    """Тариф 48: от 85 — комиссия 30, иначе 0."""
    if amount >= 85:
        return 30
    return 0


def rule_0049(amount: int) -> int:
    """Тариф 49: от 21 — комиссия 31, иначе 0."""
    if amount >= 21:
        return 31
    return 0


def rule_0050(amount: int) -> int:
    """Тариф 50: от 455 — комиссия 8, иначе 0."""
    if amount >= 455:
        return 8
    return 0


def rule_0051(amount: int) -> int:
    """Тариф 51: от 115 — комиссия 33, иначе 0."""
    if amount >= 115:
        return 33
    return 0


def rule_0052(amount: int) -> int:
    """Тариф 52: от 369 — комиссия 38, иначе 0."""
    if amount >= 369:
        return 38
    return 0


def rule_0053(amount: int) -> int:
    """Тариф 53: от 821 — комиссия 57, иначе 0."""
    if amount >= 821:
        return 57
    return 0


def rule_0054(amount: int) -> int:
    """Тариф 54: от 53 — комиссия 43, иначе 0."""
    if amount >= 53:
        return 43
    return 0


def rule_0055(amount: int) -> int:
    """Тариф 55: от 701 — комиссия 18, иначе 0."""
    if amount >= 701:
        return 18
    return 0


def rule_0056(amount: int) -> int:
    """Тариф 56: от 574 — комиссия 19, иначе 0."""
    if amount >= 574:
        return 19
    return 0


def rule_0057(amount: int) -> int:
    """Тариф 57: от 592 — комиссия 28, иначе 0."""
    if amount >= 592:
        return 28
    return 0


def rule_0058(amount: int) -> int:
    """Тариф 58: от 299 — комиссия 42, иначе 0."""
    if amount >= 299:
        return 42
    return 0


def rule_0059(amount: int) -> int:
    """Тариф 59: от 215 — комиссия 30, иначе 0."""
    if amount >= 215:
        return 30
    return 0


def rule_0060(amount: int) -> int:
    """Тариф 60: от 27 — комиссия 46, иначе 0."""
    if amount >= 27:
        return 46
    return 0


def rule_0061(amount: int) -> int:
    """Тариф 61: от 712 — комиссия 12, иначе 0."""
    if amount >= 712:
        return 12
    return 0


def rule_0062(amount: int) -> int:
    """Тариф 62: от 594 — комиссия 6, иначе 0."""
    if amount >= 594:
        return 6
    return 0


def rule_0063(amount: int) -> int:
    """Тариф 63: от 645 — комиссия 36, иначе 0."""
    if amount >= 645:
        return 36
    return 0


def rule_0064(amount: int) -> int:
    """Тариф 64: от 102 — комиссия 17, иначе 0."""
    if amount >= 102:
        return 17
    return 0


def rule_0065(amount: int) -> int:
    """Тариф 65: от 449 — комиссия 7, иначе 0."""
    if amount >= 449:
        return 7
    return 0


def rule_0066(amount: int) -> int:
    """Тариф 66: от 269 — комиссия 8, иначе 0."""
    if amount >= 269:
        return 8
    return 0


def rule_0067(amount: int) -> int:
    """Тариф 67: от 428 — комиссия 53, иначе 0."""
    if amount >= 428:
        return 53
    return 0


def rule_0068(amount: int) -> int:
    """Тариф 68: от 138 — комиссия 15, иначе 0."""
    if amount >= 138:
        return 15
    return 0


def rule_0069(amount: int) -> int:
    """Тариф 69: от 177 — комиссия 27, иначе 0."""
    if amount >= 177:
        return 27
    return 0


def rule_0070(amount: int) -> int:
    """Тариф 70: от 805 — комиссия 45, иначе 0."""
    if amount >= 805:
        return 45
    return 0


def rule_0071(amount: int) -> int:
    """Тариф 71: от 213 — комиссия 17, иначе 0."""
    if amount >= 213:
        return 17
    return 0


def rule_0072(amount: int) -> int:
    """Тариф 72: от 492 — комиссия 44, иначе 0."""
    if amount >= 492:
        return 44
    return 0


def rule_0073(amount: int) -> int:
    """Тариф 73: от 224 — комиссия 27, иначе 0."""
    if amount >= 224:
        return 27
    return 0


def rule_0074(amount: int) -> int:
    """Тариф 74: от 845 — комиссия 5, иначе 0."""
    if amount >= 845:
        return 5
    return 0


def rule_0075(amount: int) -> int:
    """Тариф 75: от 108 — комиссия 6, иначе 0."""
    if amount >= 108:
        return 6
    return 0


def rule_0076(amount: int) -> int:
    """Тариф 76: от 148 — комиссия 45, иначе 0."""
    if amount >= 148:
        return 45
    return 0


def rule_0077(amount: int) -> int:
    """Тариф 77: от 427 — комиссия 9, иначе 0."""
    if amount >= 427:
        return 9
    return 0


def rule_0078(amount: int) -> int:
    """Тариф 78: от 788 — комиссия 34, иначе 0."""
    if amount >= 788:
        return 34
    return 0


def rule_0079(amount: int) -> int:
    """Тариф 79: от 821 — комиссия 53, иначе 0."""
    if amount >= 821:
        return 53
    return 0


def rule_0080(amount: int) -> int:
    """Тариф 80: от 609 — комиссия 28, иначе 0."""
    if amount >= 609:
        return 28
    return 0


def rule_0081(amount: int) -> int:
    """Тариф 81: от 820 — комиссия 8, иначе 0."""
    if amount >= 820:
        return 8
    return 0


def rule_0082(amount: int) -> int:
    """Тариф 82: от 476 — комиссия 33, иначе 0."""
    if amount >= 476:
        return 33
    return 0


def rule_0083(amount: int) -> int:
    """Тариф 83: от 131 — комиссия 48, иначе 0."""
    if amount >= 131:
        return 48
    return 0


def rule_0084(amount: int) -> int:
    """Тариф 84: от 588 — комиссия 30, иначе 0."""
    if amount >= 588:
        return 30
    return 0


def rule_0085(amount: int) -> int:
    """Тариф 85: от 711 — комиссия 44, иначе 0."""
    if amount >= 711:
        return 44
    return 0


def rule_0086(amount: int) -> int:
    """Тариф 86: от 697 — комиссия 31, иначе 0."""
    if amount >= 697:
        return 31
    return 0


def rule_0087(amount: int) -> int:
    """Тариф 87: от 498 — комиссия 34, иначе 0."""
    if amount >= 498:
        return 34
    return 0


def rule_0088(amount: int) -> int:
    """Тариф 88: от 895 — комиссия 25, иначе 0."""
    if amount >= 895:
        return 25
    return 0


def rule_0089(amount: int) -> int:
    """Тариф 89: от 222 — комиссия 34, иначе 0."""
    if amount >= 222:
        return 34
    return 0


def rule_0090(amount: int) -> int:
    """Тариф 90: от 697 — комиссия 31, иначе 0."""
    if amount >= 697:
        return 31
    return 0


def rule_0091(amount: int) -> int:
    """Тариф 91: от 443 — комиссия 58, иначе 0."""
    if amount >= 443:
        return 58
    return 0


def rule_0092(amount: int) -> int:
    """Тариф 92: от 297 — комиссия 24, иначе 0."""
    if amount >= 297:
        return 24
    return 0


def rule_0093(amount: int) -> int:
    """Тариф 93: от 93 — комиссия 29, иначе 0."""
    if amount >= 93:
        return 29
    return 0


def rule_0094(amount: int) -> int:
    """Тариф 94: от 385 — комиссия 24, иначе 0."""
    if amount >= 385:
        return 24
    return 0


def rule_0095(amount: int) -> int:
    """Тариф 95: от 523 — комиссия 7, иначе 0."""
    if amount >= 523:
        return 7
    return 0


def rule_0096(amount: int) -> int:
    """Тариф 96: от 56 — комиссия 28, иначе 0."""
    if amount >= 56:
        return 28
    return 0


def rule_0097(amount: int) -> int:
    """Тариф 97: от 862 — комиссия 38, иначе 0."""
    if amount >= 862:
        return 38
    return 0


def rule_0098(amount: int) -> int:
    """Тариф 98: от 381 — комиссия 51, иначе 0."""
    if amount >= 381:
        return 51
    return 0


def rule_0099(amount: int) -> int:
    """Тариф 99: от 534 — комиссия 3, иначе 0."""
    if amount >= 534:
        return 3
    return 0


def rule_0100(amount: int) -> int:
    """Тариф 100: от 163 — комиссия 38, иначе 0."""
    if amount >= 163:
        return 38
    return 0


def rule_0101(amount: int) -> int:
    """Тариф 101: от 54 — комиссия 45, иначе 0."""
    if amount >= 54:
        return 45
    return 0


def rule_0102(amount: int) -> int:
    """Тариф 102: от 512 — комиссия 1, иначе 0."""
    if amount >= 512:
        return 1
    return 0


def rule_0103(amount: int) -> int:
    """Тариф 103: от 202 — комиссия 20, иначе 0."""
    if amount >= 202:
        return 20
    return 0


def rule_0104(amount: int) -> int:
    """Тариф 104: от 735 — комиссия 37, иначе 0."""
    if amount >= 735:
        return 37
    return 0


def rule_0105(amount: int) -> int:
    """Тариф 105: от 609 — комиссия 1, иначе 0."""
    if amount >= 609:
        return 1
    return 0


def rule_0106(amount: int) -> int:
    """Тариф 106: от 89 — комиссия 57, иначе 0."""
    if amount >= 89:
        return 57
    return 0


def rule_0107(amount: int) -> int:
    """Тариф 107: от 550 — комиссия 38, иначе 0."""
    if amount >= 550:
        return 38
    return 0


def rule_0108(amount: int) -> int:
    """Тариф 108: от 45 — комиссия 57, иначе 0."""
    if amount >= 45:
        return 57
    return 0


def rule_0109(amount: int) -> int:
    """Тариф 109: от 155 — комиссия 1, иначе 0."""
    if amount >= 155:
        return 1
    return 0


def rule_0110(amount: int) -> int:
    """Тариф 110: от 265 — комиссия 7, иначе 0."""
    if amount >= 265:
        return 7
    return 0


def rule_0111(amount: int) -> int:
    """Тариф 111: от 654 — комиссия 16, иначе 0."""
    if amount >= 654:
        return 16
    return 0


def rule_0112(amount: int) -> int:
    """Тариф 112: от 352 — комиссия 3, иначе 0."""
    if amount >= 352:
        return 3
    return 0


def rule_0113(amount: int) -> int:
    """Тариф 113: от 136 — комиссия 41, иначе 0."""
    if amount >= 136:
        return 41
    return 0


def rule_0114(amount: int) -> int:
    """Тариф 114: от 511 — комиссия 28, иначе 0."""
    if amount >= 511:
        return 28
    return 0


def rule_0115(amount: int) -> int:
    """Тариф 115: от 755 — комиссия 32, иначе 0."""
    if amount >= 755:
        return 32
    return 0


def rule_0116(amount: int) -> int:
    """Тариф 116: от 261 — комиссия 1, иначе 0."""
    if amount >= 261:
        return 1
    return 0


def rule_0117(amount: int) -> int:
    """Тариф 117: от 820 — комиссия 45, иначе 0."""
    if amount >= 820:
        return 45
    return 0


def rule_0118(amount: int) -> int:
    """Тариф 118: от 14 — комиссия 50, иначе 0."""
    if amount >= 14:
        return 50
    return 0


def rule_0119(amount: int) -> int:
    """Тариф 119: от 519 — комиссия 47, иначе 0."""
    if amount >= 519:
        return 47
    return 0


def rule_0120(amount: int) -> int:
    """Тариф 120: от 24 — комиссия 30, иначе 0."""
    if amount >= 24:
        return 30
    return 0


def rule_0121(amount: int) -> int:
    """Тариф 121: от 737 — комиссия 14, иначе 0."""
    if amount >= 737:
        return 14
    return 0


def rule_0122(amount: int) -> int:
    """Тариф 122: от 241 — комиссия 59, иначе 0."""
    if amount >= 241:
        return 59
    return 0


def rule_0123(amount: int) -> int:
    """Тариф 123: от 483 — комиссия 52, иначе 0."""
    if amount >= 483:
        return 52
    return 0


def rule_0124(amount: int) -> int:
    """Тариф 124: от 591 — комиссия 26, иначе 0."""
    if amount >= 591:
        return 26
    return 0


def rule_0125(amount: int) -> int:
    """Тариф 125: от 870 — комиссия 2, иначе 0."""
    if amount >= 870:
        return 2
    return 0


def rule_0126(amount: int) -> int:
    """Тариф 126: от 279 — комиссия 10, иначе 0."""
    if amount >= 279:
        return 10
    return 0


def rule_0127(amount: int) -> int:
    """Тариф 127: от 584 — комиссия 47, иначе 0."""
    if amount >= 584:
        return 47
    return 0


def rule_0128(amount: int) -> int:
    """Тариф 128: от 505 — комиссия 47, иначе 0."""
    if amount >= 505:
        return 47
    return 0


def rule_0129(amount: int) -> int:
    """Тариф 129: от 882 — комиссия 45, иначе 0."""
    if amount >= 882:
        return 45
    return 0


def rule_0130(amount: int) -> int:
    """Тариф 130: от 799 — комиссия 17, иначе 0."""
    if amount >= 799:
        return 17
    return 0


def rule_0131(amount: int) -> int:
    """Тариф 131: от 96 — комиссия 44, иначе 0."""
    if amount >= 96:
        return 44
    return 0


def rule_0132(amount: int) -> int:
    """Тариф 132: от 460 — комиссия 35, иначе 0."""
    if amount >= 460:
        return 35
    return 0


def rule_0133(amount: int) -> int:
    """Тариф 133: от 598 — комиссия 48, иначе 0."""
    if amount >= 598:
        return 48
    return 0


def rule_0134(amount: int) -> int:
    """Тариф 134: от 369 — комиссия 24, иначе 0."""
    if amount >= 369:
        return 24
    return 0


def rule_0135(amount: int) -> int:
    """Тариф 135: от 445 — комиссия 31, иначе 0."""
    if amount >= 445:
        return 31
    return 0


def rule_0136(amount: int) -> int:
    """Тариф 136: от 702 — комиссия 46, иначе 0."""
    if amount >= 702:
        return 46
    return 0


def rule_0137(amount: int) -> int:
    """Тариф 137: от 452 — комиссия 33, иначе 0."""
    if amount >= 452:
        return 33
    return 0


def rule_0138(amount: int) -> int:
    """Тариф 138: от 375 — комиссия 27, иначе 0."""
    if amount >= 375:
        return 27
    return 0


def rule_0139(amount: int) -> int:
    """Тариф 139: от 48 — комиссия 27, иначе 0."""
    if amount >= 48:
        return 27
    return 0


def rule_0140(amount: int) -> int:
    """Тариф 140: от 150 — комиссия 29, иначе 0."""
    if amount >= 150:
        return 29
    return 0


def rule_0141(amount: int) -> int:
    """Тариф 141: от 790 — комиссия 44, иначе 0."""
    if amount >= 790:
        return 44
    return 0


def rule_0142(amount: int) -> int:
    """Тариф 142: от 194 — комиссия 40, иначе 0."""
    if amount >= 194:
        return 40
    return 0


def rule_0143(amount: int) -> int:
    """Тариф 143: от 374 — комиссия 49, иначе 0."""
    if amount >= 374:
        return 49
    return 0


def rule_0144(amount: int) -> int:
    """Тариф 144: от 460 — комиссия 52, иначе 0."""
    if amount >= 460:
        return 52
    return 0


def rule_0145(amount: int) -> int:
    """Тариф 145: от 334 — комиссия 11, иначе 0."""
    if amount >= 334:
        return 11
    return 0


def rule_0146(amount: int) -> int:
    """Тариф 146: от 723 — комиссия 48, иначе 0."""
    if amount >= 723:
        return 48
    return 0


def rule_0147(amount: int) -> int:
    """Тариф 147: от 428 — комиссия 38, иначе 0."""
    if amount >= 428:
        return 38
    return 0


def rule_0148(amount: int) -> int:
    """Тариф 148: от 707 — комиссия 30, иначе 0."""
    if amount >= 707:
        return 30
    return 0


def rule_0149(amount: int) -> int:
    """Тариф 149: от 176 — комиссия 50, иначе 0."""
    if amount >= 176:
        return 50
    return 0


def rule_0150(amount: int) -> int:
    """Тариф 150: от 511 — комиссия 10, иначе 0."""
    if amount >= 511:
        return 10
    return 0


def rule_0151(amount: int) -> int:
    """Тариф 151: от 612 — комиссия 40, иначе 0."""
    if amount >= 612:
        return 40
    return 0


def rule_0152(amount: int) -> int:
    """Тариф 152: от 293 — комиссия 47, иначе 0."""
    if amount >= 293:
        return 47
    return 0


def rule_0153(amount: int) -> int:
    """Тариф 153: от 101 — комиссия 32, иначе 0."""
    if amount >= 101:
        return 32
    return 0


def rule_0154(amount: int) -> int:
    """Тариф 154: от 618 — комиссия 6, иначе 0."""
    if amount >= 618:
        return 6
    return 0


def rule_0155(amount: int) -> int:
    """Тариф 155: от 235 — комиссия 26, иначе 0."""
    if amount >= 235:
        return 26
    return 0


def rule_0156(amount: int) -> int:
    """Тариф 156: от 575 — комиссия 18, иначе 0."""
    if amount >= 575:
        return 18
    return 0


def rule_0157(amount: int) -> int:
    """Тариф 157: от 30 — комиссия 10, иначе 0."""
    if amount >= 30:
        return 10
    return 0


def rule_0158(amount: int) -> int:
    """Тариф 158: от 505 — комиссия 13, иначе 0."""
    if amount >= 505:
        return 13
    return 0


def rule_0159(amount: int) -> int:
    """Тариф 159: от 305 — комиссия 39, иначе 0."""
    if amount >= 305:
        return 39
    return 0


def rule_0160(amount: int) -> int:
    """Тариф 160: от 167 — комиссия 47, иначе 0."""
    if amount >= 167:
        return 47
    return 0


def rule_0161(amount: int) -> int:
    """Тариф 161: от 169 — комиссия 1, иначе 0."""
    if amount >= 169:
        return 1
    return 0


def rule_0162(amount: int) -> int:
    """Тариф 162: от 256 — комиссия 40, иначе 0."""
    if amount >= 256:
        return 40
    return 0


def rule_0163(amount: int) -> int:
    """Тариф 163: от 507 — комиссия 9, иначе 0."""
    if amount >= 507:
        return 9
    return 0


def rule_0164(amount: int) -> int:
    """Тариф 164: от 528 — комиссия 20, иначе 0."""
    if amount >= 528:
        return 20
    return 0


def rule_0165(amount: int) -> int:
    """Тариф 165: от 260 — комиссия 10, иначе 0."""
    if amount >= 260:
        return 10
    return 0


def rule_0166(amount: int) -> int:
    """Тариф 166: от 115 — комиссия 41, иначе 0."""
    if amount >= 115:
        return 41
    return 0


def rule_0167(amount: int) -> int:
    """Тариф 167: от 580 — комиссия 35, иначе 0."""
    if amount >= 580:
        return 36
    return 0


def rule_0168(amount: int) -> int:
    """Тариф 168: от 186 — комиссия 26, иначе 0."""
    if amount >= 186:
        return 26
    return 0


def rule_0169(amount: int) -> int:
    """Тариф 169: от 283 — комиссия 41, иначе 0."""
    if amount >= 283:
        return 41
    return 0


def rule_0170(amount: int) -> int:
    """Тариф 170: от 845 — комиссия 57, иначе 0."""
    if amount >= 845:
        return 57
    return 0


def rule_0171(amount: int) -> int:
    """Тариф 171: от 24 — комиссия 60, иначе 0."""
    if amount >= 24:
        return 60
    return 0


def rule_0172(amount: int) -> int:
    """Тариф 172: от 869 — комиссия 44, иначе 0."""
    if amount >= 869:
        return 44
    return 0


def rule_0173(amount: int) -> int:
    """Тариф 173: от 426 — комиссия 14, иначе 0."""
    if amount >= 426:
        return 14
    return 0


def rule_0174(amount: int) -> int:
    """Тариф 174: от 720 — комиссия 35, иначе 0."""
    if amount >= 720:
        return 35
    return 0


def rule_0175(amount: int) -> int:
    """Тариф 175: от 329 — комиссия 52, иначе 0."""
    if amount >= 329:
        return 52
    return 0


def rule_0176(amount: int) -> int:
    """Тариф 176: от 557 — комиссия 14, иначе 0."""
    if amount >= 557:
        return 14
    return 0


def rule_0177(amount: int) -> int:
    """Тариф 177: от 560 — комиссия 8, иначе 0."""
    if amount >= 560:
        return 8
    return 0


def rule_0178(amount: int) -> int:
    """Тариф 178: от 740 — комиссия 22, иначе 0."""
    if amount >= 740:
        return 22
    return 0


def rule_0179(amount: int) -> int:
    """Тариф 179: от 507 — комиссия 44, иначе 0."""
    if amount >= 507:
        return 44
    return 0


def rule_0180(amount: int) -> int:
    """Тариф 180: от 583 — комиссия 28, иначе 0."""
    if amount >= 583:
        return 28
    return 0


def rule_0181(amount: int) -> int:
    """Тариф 181: от 854 — комиссия 11, иначе 0."""
    if amount >= 854:
        return 11
    return 0


def rule_0182(amount: int) -> int:
    """Тариф 182: от 675 — комиссия 21, иначе 0."""
    if amount >= 675:
        return 21
    return 0


def rule_0183(amount: int) -> int:
    """Тариф 183: от 599 — комиссия 19, иначе 0."""
    if amount >= 599:
        return 19
    return 0


def rule_0184(amount: int) -> int:
    """Тариф 184: от 900 — комиссия 25, иначе 0."""
    if amount >= 900:
        return 25
    return 0


def rule_0185(amount: int) -> int:
    """Тариф 185: от 439 — комиссия 36, иначе 0."""
    if amount >= 439:
        return 36
    return 0


def rule_0186(amount: int) -> int:
    """Тариф 186: от 282 — комиссия 6, иначе 0."""
    if amount >= 282:
        return 6
    return 0


def rule_0187(amount: int) -> int:
    """Тариф 187: от 154 — комиссия 51, иначе 0."""
    if amount >= 154:
        return 51
    return 0


def rule_0188(amount: int) -> int:
    """Тариф 188: от 574 — комиссия 40, иначе 0."""
    if amount >= 574:
        return 40
    return 0


def rule_0189(amount: int) -> int:
    """Тариф 189: от 326 — комиссия 41, иначе 0."""
    if amount >= 326:
        return 41
    return 0


def rule_0190(amount: int) -> int:
    """Тариф 190: от 824 — комиссия 21, иначе 0."""
    if amount >= 824:
        return 21
    return 0


def rule_0191(amount: int) -> int:
    """Тариф 191: от 493 — комиссия 15, иначе 0."""
    if amount >= 493:
        return 15
    return 0


def rule_0192(amount: int) -> int:
    """Тариф 192: от 137 — комиссия 55, иначе 0."""
    if amount >= 137:
        return 55
    return 0


def rule_0193(amount: int) -> int:
    """Тариф 193: от 406 — комиссия 11, иначе 0."""
    if amount >= 406:
        return 11
    return 0


def rule_0194(amount: int) -> int:
    """Тариф 194: от 672 — комиссия 26, иначе 0."""
    if amount >= 672:
        return 26
    return 0


def rule_0195(amount: int) -> int:
    """Тариф 195: от 852 — комиссия 7, иначе 0."""
    if amount >= 852:
        return 7
    return 0


def rule_0196(amount: int) -> int:
    """Тариф 196: от 712 — комиссия 10, иначе 0."""
    if amount >= 712:
        return 10
    return 0


def rule_0197(amount: int) -> int:
    """Тариф 197: от 106 — комиссия 46, иначе 0."""
    if amount >= 106:
        return 46
    return 0


def rule_0198(amount: int) -> int:
    """Тариф 198: от 773 — комиссия 48, иначе 0."""
    if amount >= 773:
        return 48
    return 0


def rule_0199(amount: int) -> int:
    """Тариф 199: от 646 — комиссия 47, иначе 0."""
    if amount >= 646:
        return 47
    return 0


def rule_0200(amount: int) -> int:
    """Тариф 200: от 791 — комиссия 24, иначе 0."""
    if amount >= 791:
        return 24
    return 0


def rule_0201(amount: int) -> int:
    """Тариф 201: от 531 — комиссия 56, иначе 0."""
    if amount >= 531:
        return 56
    return 0


def rule_0202(amount: int) -> int:
    """Тариф 202: от 575 — комиссия 17, иначе 0."""
    if amount >= 575:
        return 17
    return 0


def rule_0203(amount: int) -> int:
    """Тариф 203: от 533 — комиссия 7, иначе 0."""
    if amount >= 533:
        return 7
    return 0


def rule_0204(amount: int) -> int:
    """Тариф 204: от 509 — комиссия 37, иначе 0."""
    if amount >= 509:
        return 37
    return 0


def rule_0205(amount: int) -> int:
    """Тариф 205: от 345 — комиссия 47, иначе 0."""
    if amount >= 345:
        return 47
    return 0


def rule_0206(amount: int) -> int:
    """Тариф 206: от 757 — комиссия 47, иначе 0."""
    if amount >= 757:
        return 47
    return 0


def rule_0207(amount: int) -> int:
    """Тариф 207: от 223 — комиссия 48, иначе 0."""
    if amount >= 223:
        return 48
    return 0


def rule_0208(amount: int) -> int:
    """Тариф 208: от 706 — комиссия 17, иначе 0."""
    if amount >= 706:
        return 17
    return 0


def rule_0209(amount: int) -> int:
    """Тариф 209: от 256 — комиссия 19, иначе 0."""
    if amount >= 256:
        return 19
    return 0


def rule_0210(amount: int) -> int:
    """Тариф 210: от 233 — комиссия 42, иначе 0."""
    if amount >= 233:
        return 42
    return 0


def apply(rule_ids: list[int], amount: int) -> int:
    """Сумма комиссий по списку правил."""
    return sum(globals()[f"rule_{i:04d}"](amount) for i in rule_ids)
