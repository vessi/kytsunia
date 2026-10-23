-- Шанс відповісти на згадку імені посеред фрази (не звернення), 0..1.
-- NULL — поведінка за замовчуванням: відповідає завжди.
ALTER TABLE chat_settings ADD COLUMN mention_chance REAL;
