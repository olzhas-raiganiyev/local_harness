# geo

Небольшие гео-утилиты.

```python
from geo import dist
dist((55.7558, 37.6173), (59.9343, 30.3351))  # ≈ 634 км
```

- `dist(a, b)` — расстояние по дуге большого круга, км;
- `route_length(points)` — длина маршрута через `dist(a, b)` между соседними точками;
- `nearest(p, candidates)`, `within(center, points, radius_km)`.
