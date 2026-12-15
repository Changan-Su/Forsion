# Read exact Task Manager table cells from a confirmed foreground-client PNG.
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.IsGenericMethodDefinition -and $_.GetParameters().Count -eq 1 -and
    $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
} | Select-Object -First 1
$fileType = [Windows.Storage.StorageFile,Windows.Storage,ContentType=WindowsRuntime]
$streamType = [Windows.Storage.Streams.IRandomAccessStream,Windows.Storage.Streams,ContentType=WindowsRuntime]
$decodeType = [Windows.Graphics.Imaging.BitmapDecoder,Windows.Graphics.Imaging,ContentType=WindowsRuntime]
$bitmapType = [Windows.Graphics.Imaging.SoftwareBitmap,Windows.Graphics.Imaging,ContentType=WindowsRuntime]
$ocrType = [Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime]
$ocrResultType = [Windows.Media.Ocr.OcrResult,Windows.Foundation,ContentType=WindowsRuntime]
$langType = [Windows.Globalization.Language,Windows.Globalization,ContentType=WindowsRuntime]
$ocrEngine = $ocrType::TryCreateFromLanguage($langType::new('en-US'))
if (!$ocrEngine) { throw 'English WinRT OCR is unavailable; the renderer was not selected.' }

function Wait-WinRT($operation, [Type]$resultType) {
    $task = $asTask.MakeGenericMethod($resultType).Invoke($null, @($operation))
    $task.GetAwaiter().GetResult()
}

function Read-TaskManagerWords([string]$picture) {
    $file = Wait-WinRT ($fileType::GetFileFromPathAsync([IO.Path]::GetFullPath($picture))) $fileType
    $stream = Wait-WinRT ($file.OpenAsync([Windows.Storage.FileAccessMode,Windows.Storage,ContentType=WindowsRuntime]::Read)) $streamType
    try {
        $decoder = Wait-WinRT ($decodeType::CreateAsync($stream)) $decodeType
        $bitmap = Wait-WinRT ($decoder.GetSoftwareBitmapAsync()) $bitmapType
        try {
            $result = Wait-WinRT ($ocrEngine.RecognizeAsync($bitmap)) $ocrResultType
            foreach ($line in $result.Lines) {
                foreach ($word in $line.Words) {
                    $r = $word.BoundingRect
                    [pscustomobject]@{ text=$word.Text; left=$r.X; top=$r.Y; right=($r.X+$r.Width);
                        x=($r.X+$r.Width/2); y=($r.Y+$r.Height/2); bottom=($r.Y+$r.Height) }
                }
            }
        } finally { $bitmap.Dispose() }
    } finally { $stream.Dispose() }
}

function Read-TaskManagerVisualRow([string]$picture, [int]$targetPid, [string]$evidencePath) {
    $words = @(Read-TaskManagerWords $picture)
    $titles = @($words | Where-Object { $_.text -ceq 'Details' })
    $headers = @($words | Where-Object { $_.text -ceq 'Status' })
    if ($titles.Count -ne 1 -or $headers.Count -ne 1 -or $headers[0].top -le $titles[0].bottom) {
        throw 'OCR could not identify the Task Manager Details table.'
    }
    $title = $titles[0]
    $header = $headers[0]
    $cells = @($words | Where-Object { $_.top -gt ($header.bottom+4) -and $_.right -lt $header.left -and $_.left -ge ($title.left-12) })
    $images = @($cells | Where-Object { $_.text -ceq 'Forsion.exe' })
    $processIdWords = @($cells | Where-Object { $_.text -ceq [string]$targetPid })
    # Save only the synthetic process words and nearby recognized column roles.
    [ordered]@{ targetPid=$targetPid; title=$title; statusHeader=$header; imageMatches=$images; exactPidMatches=$processIdWords;
        cellsBeforeStatus=$cells.Count } | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $evidencePath
    if ($cells.Count -ne 2 -or $images.Count -ne 1 -or $processIdWords.Count -ne 1) {
        throw 'OCR did not show a single exact image and PID in the filtered table.'
    }
    $image = $images[0]
    $pidCell = $processIdWords[0]
    $status = @($words | Where-Object { $_.text -ceq 'Running' -and $_.left -ge ($header.left-3) -and
        $_.left -le ($header.left+10) -and [Math]::Abs($_.y-$image.y) -le 3 })
    if ([Math]::Abs($image.y-$pidCell.y) -gt 3 -or $pidCell.left -le ($image.right+12) -or
        $header.left -le ($pidCell.right+12) -or $status.Count -ne 1) {
        throw 'The exact process name and PID did not align as a running Details row.'
    }
    $endWords = @($words | Where-Object { $_.text -ceq 'End' -and $_.x -gt $header.x -and [Math]::Abs($_.y-$title.y) -le 7 })
    $taskWords = @($words | Where-Object { $_.text -ceq 'task' -and $endWords.Count -eq 1 -and
        [Math]::Abs($_.y-$endWords[0].y) -le 3 -and $_.left -gt $endWords[0].right -and $_.left -le ($endWords[0].right+9) })
    if ($endWords.Count -ne 1 -or $taskWords.Count -ne 1) { throw 'The End task toolbar label was not unambiguous in the real image.' }
    [pscustomobject]@{
        image=$image; pidCell=$pidCell; title=$title
        toolbar=[pscustomobject]@{x=(($endWords[0].left+$taskWords[0].right)/2); y=(($endWords[0].y+$taskWords[0].y)/2)}
        nameSample=[int](($image.right+$pidCell.left)/2)
        pidSample=[int](($pidCell.right+$header.left)/2)
    }
}
