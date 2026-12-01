$root = "e:\email marketing"
Start-Process -WindowStyle Hidden -FilePath "node" -ArgumentList ('"' + (Join-Path $root "node_modules\tsx\dist\cli.mjs") + '"'), "src\server.ts" -WorkingDirectory (Join-Path $root "apps\api") -RedirectStandardOutput (Join-Path $root ".logs\api.out.log") -RedirectStandardError (Join-Path $root ".logs\api.err.log")
