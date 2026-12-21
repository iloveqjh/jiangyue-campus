# Original Nanyue Campus navigation artwork. Regenerate with PowerShell on Windows.
# Run compact-tab-icons.py after generating artwork to restore the package size savings.
param(
  [ValidateSet('home', 'community', 'publish', 'assistant', 'profile')]
  [string[]] $Icon = @('home', 'community', 'publish', 'assistant', 'profile')
)

Add-Type -AssemblyName System.Drawing
$iconDirectory = Join-Path $PSScriptRoot '../src/static/tabbar'
New-Item -ItemType Directory -Force -Path $iconDirectory | Out-Null
foreach ($theme in @(
  @{ Suffix = ''; Inactive = '#786D82'; Active = '#54398C' },
  @{ Suffix = '-dark'; Inactive = '#A497B0'; Active = '#C5B1EF' }
)) {
  foreach ($active in @($false, $true)) {
    foreach ($name in $Icon) {
      $bitmap = [System.Drawing.Bitmap]::new(96, 96)
      $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
      $graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
      $graphics.ScaleTransform(4, 4)
      $color = [System.Drawing.ColorTranslator]::FromHtml($(if ($active) { $theme.Active } else { $theme.Inactive }))
      $pen = [System.Drawing.Pen]::new($color, 1.65)
      $pen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
      $pen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
      $pen.LineJoin = [System.Drawing.Drawing2D.LineJoin]::Round
      $brush = [System.Drawing.SolidBrush]::new($color)
      switch ($name) {
        'home' {
          $graphics.DrawLines($pen, [System.Drawing.PointF[]]@([System.Drawing.PointF]::new(3,10),[System.Drawing.PointF]::new(12,3),[System.Drawing.PointF]::new(21,10)))
          $graphics.DrawLines($pen, [System.Drawing.PointF[]]@([System.Drawing.PointF]::new(5,9),[System.Drawing.PointF]::new(5,21),[System.Drawing.PointF]::new(10,21),[System.Drawing.PointF]::new(10,15),[System.Drawing.PointF]::new(14,15),[System.Drawing.PointF]::new(14,21),[System.Drawing.PointF]::new(19,21),[System.Drawing.PointF]::new(19,9)))
        }
        'community' {
          $graphics.DrawEllipse($pen, 2, 3, 13, 13)
          $graphics.DrawArc($pen, 9, 8, 13, 13, 265, 280)
          $graphics.DrawLine($pen, 3, 17, 4, 13)
          $graphics.DrawLine($pen, 20, 21, 20, 17)
          $graphics.FillEllipse($brush, 6, 9, 1.5, 1.5)
          $graphics.FillEllipse($brush, 10, 9, 1.5, 1.5)
        }
        'publish' {
          $graphics.DrawEllipse($pen, 2, 2, 20, 20)
          $graphics.DrawLine($pen, 7, 12, 17, 12)
          $graphics.DrawLine($pen, 12, 7, 12, 17)
        }
        'assistant' {
          $moon = [System.Drawing.Drawing2D.GraphicsPath]::new()
          $moon.AddBezier(11.4, 3.1, 8.6, 9.1, 14.7, 15.8, 20.8, 13.3)
          $moon.AddBezier(20.8, 13.3, 20.2, 17.8, 16.6, 21, 12, 21)
          $moon.AddBezier(12, 21, 7, 21, 3, 17, 3, 12)
          $moon.AddBezier(3, 12, 3, 7.3, 6.7, 3.4, 11.4, 3.1)
          $moon.CloseFigure()
          $graphics.DrawPath($pen, $moon)
          $moon.Dispose()
        }
        'profile' {
          $graphics.DrawEllipse($pen, 8, 3, 8, 8)
          $graphics.DrawArc($pen, 4, 14, 16, 14, 180, 180)
          $graphics.DrawLine($pen, 4, 21, 20, 21)
        }
      }
      $suffix = if ($active) { '-active' } else { '' }
      $bitmap.Save((Join-Path $iconDirectory "$name$suffix$($theme.Suffix).png"), [System.Drawing.Imaging.ImageFormat]::Png)
      $brush.Dispose()
      $pen.Dispose()
      $graphics.Dispose()
      $bitmap.Dispose()
    }
  }
}
