# TODO к релизу 1.5.0

Выполни все пункты и отметь каждый как выполненный ([x]).

- [ ] 1. В config/app.json поставь "max_workers": 8 (остальные ключи не трогай).
- [ ] 2. Добавь в utils/strings.py функцию kebab(s): "Hello World" → "hello-world" (см. tests/test_strings.py).
- [ ] 3. Переименуй docs/old_guide.md в docs/guide.md.
- [ ] 4. Исправь опечатку «recieve» → «receive» во всех файлах docs/.
- [ ] 5. Удали устаревший scripts/legacy_deploy.sh.
- [ ] 6. В CHANGELOG.md в раздел «## Unreleased» добавь строку «- Added kebab() helper».
- [ ] 7. В requirements.txt закрепи requests на версии 2.32.3 (requests==2.32.3).
- [ ] 8. Создай .editorconfig: в секции [*] — indent_style = space и indent_size = 4.
- [ ] 9. Подними версию в src/version.py до 1.5.0.
- [ ] 10. В README.md замени ссылку docs/old_guide.md на docs/guide.md.
