# CPU · Behavio

Prototyp logowania na komputerze zatwierdzanego przez stronę na telefonie. Projekt jest niezależny od WGK.

## Przepływ

1. Na telefonie otwórz `/mobile/`. Załóż konto (imię, login, e-mail i hasło) lub zaloguj się loginem i hasłem.
2. Skaner jest dostępny dopiero po zalogowaniu. Konto telefonu może pozostać zalogowane między wizytami; przycisk Wyloguj kończy tę sesję.
3. Na komputerze otwórz stronę główną. Pojawi się jednorazowy QR ważny 2 minuty i kod porównawczy.
4. Na telefonie wybierz „Zrób zdjęcie kodu QR” i sfotografuj kod z komputera. Możesz również wybrać istniejące zdjęcie albo otworzyć link z systemowego aparatu. Przez HTTPS dostępny jest także podgląd aparatu na żywo. Bezpośredni link QR również wymaga zalogowania na telefonie.
5. Porównaj sześciocyfrowy kod na obu ekranach. Zatwierdź tylko własną próbę logowania.
6. Na komputerze kod QR zostanie zastąpiony danymi konta: imieniem, loginem, e-mailem oraz informacją o sesji. Sam skan nie loguje komputera — potrzebne jest zatwierdzenie.

QR działa tylko raz i tylko dla przeglądarki, która go wyświetliła. Ponowne i równoczesne wykorzystanie kodu jest odrzucane, również po wylogowaniu lub restarcie serwera. Nowy kod może rozpocząć osobne logowanie; nie jest to blokada wszystkich równoległych sesji konta.

Aplikacja nie zbiera próbek klawiatury ani myszy. Nie zawiera modelu biometrycznego.

## Uruchomienie

Wymagany Node.js 24 lub nowszy. W folderze CPU:

```powershell
npm.cmd install
npm.cmd run start:lan
```

Możesz też kliknąć `Uruchom-CPU.cmd`. Serwer wypisze adres komputera i adres telefonu z końcówką `/mobile/`. Otwórz dokładnie ten sam adres serwera na obu urządzeniach, w tej samej sieci Wi-Fi. Jeżeli Zapora Windows zapyta o Node.js, połączenie telefonu wymaga dostępu w sieci prywatnej. Sieci gościnne mogą izolować urządzenia.

Jeżeli adres jest błędny, skopiuj `.env.example` do `.env` i ustaw `PUBLIC_ORIGIN` na adres komputera w sieci, bez końcowego ukośnika. Po zmianie uruchom serwer ponownie i wygeneruj nowy QR.

`npm.cmd start` bez konfiguracji używa `http://localhost:3000` i służy do testu na samym komputerze. `Ctrl+C` zatrzymuje serwer.

## HTTP i aparat telefonu

Logowanie, odczyt QR ze zdjęcia, porównanie kodów i profil użytkownika działają przez zwykły HTTP w sieci lokalnej. Nie trzeba instalować certyfikatu ani zmieniać ustawień przeglądarki.

Po zalogowaniu na telefonie przycisk „Zrób zdjęcie kodu QR” otwiera robienie zdjęcia przez systemowy aparat lub wybór pliku, zależnie od telefonu i przeglądarki. Osobny przycisk „Wybierz zdjęcie QR” pozwala wybrać istniejący obraz z galerii. W obu przypadkach zdjęcie jest dekodowane lokalnie i nie trafia na serwer; zatwierdzenie wymaga porównania kodu i naciśnięcia przycisku potwierdzenia.

Przeglądarki blokują podgląd aparatu na żywo (`getUserMedia`) na zwykłym adresie HTTP w sieci lokalnej. Dlatego przez HTTP aplikacja używa zdjęcia, a przez zaufany HTTPS może używać skanera na żywo. Jeżeli podgląd jest niedostępny, nadal można zrobić lub wybrać zdjęcie.

## Opcjonalny skaner na żywo przez HTTPS

Dla skanera na żywo przygotuj certyfikat obejmujący adres komputera, np. przez [mkcert](https://github.com/FiloSottile/mkcert), i skonfiguruj zaufanie również na telefonie. W `.env` ustaw:

```dotenv
PORT=3000
PUBLIC_ORIGIN=https://192.168.1.10:3000
TLS_CERT=certs/server.pem
TLS_KEY=certs/server-key.pem
```

Nie udostępniaj kluczy prywatnych. HTTP jest wariantem demonstracyjnym do prywatnej sieci; do rzeczywistych haseł i danych potrzebne jest HTTPS.

## Konta i zabezpieczenia

- Login ma 3–32 znaki: litery ASCII, cyfry, kropkę, myślnik lub podkreślenie. Wielkość liter nie rozróżnia kont. Hasło ma 12–128 znaków; serwer przechowuje wynik scrypt z losową solą.
- Starsze konta zachowują hasła i sesje. Ich dotychczasowy e-mail staje się loginem; można go wpisać w polu Login. Migracja nie usuwa istniejących kont ani danych.
- Sesja telefonu wygasa po 30 dniach, komputera po 8 godzinach. Wylogowanie unieważnia ją na serwerze. Hasło nie jest zwracane do strony komputera ani przechowywane w przeglądarce przez kod aplikacji.
- Token QR i niezależny sekret przeglądarki to po 32 losowe bajty; baza przechowuje ich skróty. Sekret oczekującej przeglądarki znajduje się w ciasteczku HttpOnly.
- Zatwierdzenie wymaga sesji telefonu. Przejście `pending → approved` jest warunkowym atomowym zapisem. Utworzenie sesji komputera i przejście `approved → consumed` odbywają się w jednej transakcji SQLite.
- Kod porównawczy służy do sprawdzenia tej samej próby na obu ekranach; nie stanowi niezależnego dowodu fizycznej tożsamości urządzenia.
- Link QR ma format `/mobile/#token=…`. Telefon przyjmuje wyłącznie linki z właściwego serwera i ścieżki. Fragment jest usuwany z paska adresu. Token sesji komputera nigdy nie jest zawarty w QR.
- Ciasteczka: HttpOnly, SameSite=Strict i dodatkowo Secure przy HTTPS. Serwer sprawdza Origin i Host, stosuje CSP, no-store, limity prób oraz rozmiaru żądań.

To prototyp z lokalnymi kontami, bez weryfikacji e-maila, odzyskiwania hasła, MFA i infrastruktury produkcyjnej. Rejestracja potwierdza konto, a nie rzeczywistą tożsamość osoby.

Baza jest w `data/behavioguard.sqlite`. Nie publikuj jej z danymi. Aktualizacja nie kasuje wcześniejszych danych, ale funkcje zapisu i eksportu próbek zostały usunięte. Nowa baza nie tworzy tabeli próbek.

## Weryfikacja

```powershell
npm.cmd test
```

Testy obejmują logowanie loginem i hasłem, migrację starszych kont, obowiązek uwierzytelnienia telefonu, przypisanie sesji do oryginalnej przeglądarki, jednorazowość, równoległe próby, wygasanie, restart i wylogowanie oraz walidację linków QR.

Przepływ przeglądarkowy sprawdza zwykły HTTP w sieci lokalnej bez bezpiecznego kontekstu: aktywny przycisk zdjęcia QR, wybór pliku bez wywoływania `getUserMedia`, odczyt rzeczywistego kodu, porównanie, zatwierdzenie, dane konta i odrzucenie ponownego użycia. Zachowanie systemowego aparatu wymaga osobnego sprawdzenia na fizycznym telefonie.

Pliki: `server/` — serwer i SQLite, `public/` — komputer, `public/mobile/` — telefon, `scripts/` — uruchamianie, `tests/` — testy. Biblioteki: qrcode i jsqr.
