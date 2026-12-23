HERE="$(cd "$(dirname "$0")" && pwd)"
TMP="$(mktemp -d)"
trap 'rm -r "$TMP"' EXIT
say -v Milena -r 170 --data-format=LEI16@22050 -o "$TMP/1.wav" 'Здравствуйте! Это третий урок, сегодня говорим о приёмке товара на складе.'
ffmpeg -v error -loop 1 -framerate 10 -i "$HERE/frames/1.png" -i "$TMP/1.wav" -af apad=pad_dur=1 -c:v libx264 -preset veryfast -pix_fmt yuv420p -c:a aac -ar 44100 -shortest -t "$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$TMP/1.wav" | awk '{print $1+1}')" "$TMP/1.mp4"
echo "file '$TMP/1.mp4'" >> "$TMP/list"
say -v Milena -r 170 --data-format=LEI16@22050 -o "$TMP/2.wav" 'Откройте адрес с экрана и введите код своего участка. Пароль выдаёт старший смены, не диспетчер.'
ffmpeg -v error -loop 1 -framerate 10 -i "$HERE/frames/2.png" -i "$TMP/2.wav" -af apad=pad_dur=1 -c:v libx264 -preset veryfast -pix_fmt yuv420p -c:a aac -ar 44100 -shortest -t "$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$TMP/2.wav" | awk '{print $1+1}')" "$TMP/2.mp4"
echo "file '$TMP/2.mp4'" >> "$TMP/list"
say -v Milena -r 170 --data-format=LEI16@22050 -o "$TMP/3.wav" 'Если привезли брак, оформите возврат в течение двух часов. И не превышайте лимит строк, он показан на экране.'
ffmpeg -v error -loop 1 -framerate 10 -i "$HERE/frames/3.png" -i "$TMP/3.wav" -af apad=pad_dur=1 -c:v libx264 -preset veryfast -pix_fmt yuv420p -c:a aac -ar 44100 -shortest -t "$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$TMP/3.wav" | awk '{print $1+1}')" "$TMP/3.mp4"
echo "file '$TMP/3.mp4'" >> "$TMP/list"
ffmpeg -v error -f concat -safe 0 -i "$TMP/list" -c copy lesson.mp4
