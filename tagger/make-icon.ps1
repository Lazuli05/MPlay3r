# Render the editable lettering layer using the Windows monospace font.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$art = [Drawing.Bitmap]::new("$PSScriptRoot\tagger-disc.png")
$canvas = [Drawing.Graphics]::FromImage($art)
$font = [Drawing.FontFamily]::new('Consolas')
$text = [Drawing.Drawing2D.GraphicsPath]::new()
$ink = [Drawing.SolidBrush]::new([Drawing.Color]::FromArgb(4, 18, 65))
try {
    $canvas.SmoothingMode = 'AntiAlias'
    $text.AddString('.mp3', $font, [int][Drawing.FontStyle]::Bold, [single]($art.Width * 0.245),
        [Drawing.PointF]::Empty, [Drawing.StringFormat]::GenericTypographic)
    $bounds = $text.GetBounds()
    $canvas.TranslateTransform(($art.Width - $bounds.Width)/2 - $bounds.X,
        $art.Height * 0.189 - $bounds.Height/2 - $bounds.Y)
    $canvas.FillPath($ink, $text)
    $art.Save("$PSScriptRoot\mplay3r_tagger\ui\tagger.png", [Drawing.Imaging.ImageFormat]::Png)
} finally {
    $ink.Dispose()
    $text.Dispose()
    $font.Dispose()
    $canvas.Dispose()
    $art.Dispose()
}
