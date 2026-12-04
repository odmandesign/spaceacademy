# Nova-proxy

En liten Cloudflare Worker som låter Nova svara på space.odman.xyz utan att din API-nyckel hamnar i webbläsaren.

## Så skyddas din plånbok

1. **Utgiftstak hos Anthropic** (det hårda skyddet). Ett separat konto/arbetsyta med t.ex. 10 USD i månaden. Tar det slut slutar Nova svara, inget mer dras.
2. **Åtkomstkod.** Utan rätt kod får ingen fråga ställa frågor, oavsett om det är en bot eller en människa. Koden finns bara i Cloudflare och i dotterns telefon.
3. **Gränser.** Högst 6 frågor per minut per nätverk och 60 frågor per dygn totalt (ändra med `DAILY_LIMIT`).
4. **Fast instruktion och korta svar.** Systemprompten ligger på servern, frågor kapas vid 1 000 tecken, svar vid ca 150 ord.
5. **CORS** släpper bara in space.odman.xyz. Det stoppar andra webbplatser, men inte botar, därför är koden det som räknas.

## Steg (ca 15 minuter)

1. **Anthropic:** gå till console.anthropic.com → Settings → Limits och sätt en månadsgräns (t.ex. 10 USD). Fyll på krediter under Billing. Skapa sedan en nyckel under API keys med namnet "nova". Kopiera den, men klistra inte in den någon annanstans än i steg 3.
2. **Cloudflare:** skapa ett gratiskonto på dash.cloudflare.com. Välj Workers & Pages → Create → Hello World. Döp den till `nova` och tryck Deploy. Tryck Edit code, ersätt allt med innehållet i `worker.js` och tryck Deploy.
3. **Hemligheter:** i workerns Settings → Variables and Secrets, lägg till två av typen *Secret*:
   - `ANTHROPIC_API_KEY` = nyckeln från steg 1
   - `ACCESS_CODE` = en kod för din dotter, minst 12 tecken, t.ex. tre ord: `komet-tre-svarthål`
4. Skicka adressen som Cloudflare visar (ser ut som `https://nova.DITTNAMN.workers.dev`) till Claude. Adressen är inte hemlig. Claude lägger in den i appen.
5. Öppna space.odman.xyz → Fråga på dotterns telefon och skriv koden en gång.

Valfritt: exakt dagsgräns över alla Cloudflare-servrar. Skapa en KV-namnrymd (Storage → KV) och bind den till workern med namnet `NOVA_KV`. Utan den räknas gränsen per server, vilket räcker för en användare.

## Om något läcker

- Koden: byt `ACCESS_CODE` i Cloudflare. Gamla koden slutar fungera direkt.
- Nyckeln: ta bort den i Anthropic Console och skapa en ny.

## Modell och kostnad

Standard är `claude-opus-5-5` med låg ansträngning: bäst faktakoll för hennes djupa fysikfrågor. Grovt räknat 1–3 kronor per 10 frågor; taket i steg 1 gäller alltid. Billigare: sätt variabeln `MODEL` till `claude-haiku-5-5`.
