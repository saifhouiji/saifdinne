# Builds the folder a shop receives: the program, its libraries and Node.js itself. Run after npm ci and npm run build.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$version = (Get-Content package.json -Raw | ConvertFrom-Json).version
$out = "package\HouijiStore-$version"
if (Test-Path package) { Remove-Item package -Recurse -Force }
New-Item -ItemType Directory $out | Out-Null
Copy-Item server, shared, dist, package.json, package-lock.json, .npmrc, windows\installer.ps1, windows\Installer.cmd, windows\Demo.cmd $out -Recurse
Copy-Item (Get-Command node).Source "$out\node.exe"
Push-Location $out
npm ci --omit=dev --no-audit --no-fund
if ($LASTEXITCODE) { throw 'npm ci failed' }
Remove-Item package-lock.json, .npmrc
# The library that runs the reader brings 130 MB of variants for browsers. These are the files Node uses.
Get-ChildItem node_modules\onnxruntime-web -Recurse -File | Where-Object { $_.Name -notin 'package.json', 'README.md', 'ort.node.min.mjs', 'ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.wasm' } | Remove-Item
# Proves that what is left reads a photo: here, a blank page.
.\node.exe -e "import jpeg from 'jpeg-js'; import { readPhoto, stopReading } from './server/ocr.ts'; const blank = jpeg.encode({ width: 640, height: 480, data: Buffer.alloc(640 * 480 * 4, 255) }, 80).data; if ((await readPhoto(blank)).lines.length) process.exit(1); await stopReading();"
if ($LASTEXITCODE) { throw 'the packaged reader does not work' }
Pop-Location
# Windows PowerShell 5.1 reads accents correctly only when the file starts with a byte order mark.
$script = [IO.File]::ReadAllText("$PWD\$out\installer.ps1")
[IO.File]::WriteAllText("$PWD\$out\installer.ps1", $script, [Text.UTF8Encoding]::new($true))
Compress-Archive $out "package\HouijiStore-$version-windows.zip"
Get-Item "package\*.zip" | ForEach-Object { Write-Host "$($_.Name) : $([math]::Round($_.Length / 1MB)) Mo" }
