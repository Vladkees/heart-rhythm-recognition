# Простий локальний веб-сервер для програми (сторінки index.html і benchmark.html).
# Він потрібен, бо браузер не дозволяє запускати Web Worker, якщо сторінку відкрито як файл (file://).
# Використовується тільки вбудований у Windows PowerShell, нічого встановлювати не треба.
#
# Запуск: start.bat (або: powershell -ExecutionPolicy Bypass -File server.ps1)
# Зупинка: закрити вікно консолі.

param(
    [int]$Port = 8080,
    [switch]$NoBrowser
)

$root = $PSScriptRoot

$mimeTypes = @{
    '.html' = 'text/html; charset=utf-8'
    '.css'  = 'text/css; charset=utf-8'
    '.js'   = 'application/javascript; charset=utf-8'
    '.json' = 'application/json; charset=utf-8'
    '.csv'  = 'text/csv; charset=utf-8'
    '.png'  = 'image/png'
    '.txt'  = 'text/plain; charset=utf-8'
    '.md'   = 'text/markdown; charset=utf-8'
    '.ico'  = 'image/x-icon'
}

# Якщо порт зайнятий іншою програмою, пробуємо наступні
$listener = $null
for ($p = $Port; $p -lt $Port + 10; $p++) {
    try {
        $listener = New-Object System.Net.HttpListener
        $listener.Prefixes.Add("http://localhost:$p/")
        $listener.Start()
        $Port = $p
        break
    } catch {
        $listener = $null
    }
}
if ($listener -eq $null) {
    Write-Host "Не вдалося запустити сервер: порти $Port-$($Port + 9) зайняті."
    Read-Host "Натисніть Enter, щоб закрити"
    exit 1
}

$url = "http://localhost:$Port/"
Write-Host "Програма працює за адресою $url"
Write-Host "Щоб зупинити сервер, закрийте це вікно."
if (-not $NoBrowser) {
    Start-Process $url
}

while ($listener.IsListening) {
    $context = $listener.GetContext()
    $response = $context.Response

    $path = [Uri]::UnescapeDataString($context.Request.Url.AbsolutePath)
    if ($path -eq '/') {
        $path = '/index.html'
    }
    $file = [IO.Path]::GetFullPath((Join-Path $root $path.TrimStart('/')))

    # Віддаємо тільки файли з папки програми
    if ($file.StartsWith($root) -and (Test-Path $file -PathType Leaf)) {
        $extension = [IO.Path]::GetExtension($file).ToLower()
        $response.ContentType = $mimeTypes[$extension]
        # Не кешувати: після зміни коду браузер одразу отримує нову версію
        $response.Headers.Add('Cache-Control', 'no-store')
        # "Cross-origin isolation": сторінка може брати ресурси лише зі свого сервера, натомість браузер
        # дає точніший таймер performance.now() (близько 5 мкс замість 100 мкс) - це важливо для бенчмарку
        $response.Headers.Add('Cross-Origin-Opener-Policy', 'same-origin')
        $response.Headers.Add('Cross-Origin-Embedder-Policy', 'require-corp')
        $bytes = [IO.File]::ReadAllBytes($file)
        $response.OutputStream.Write($bytes, 0, $bytes.Length)
    } else {
        $response.StatusCode = 404
    }
    $response.Close()
}
