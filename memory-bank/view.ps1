param([switch]$Check)
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName PresentationFramework
$node=Join-Path (Split-Path $PSScriptRoot) 'Dafeiyu-local\resources\runtime\node\node.exe'
$bank=Join-Path $PSScriptRoot 'bank.mjs'
function Read-FishLibrary([string]$action,[string]$key='') {
    $res=& $node --disable-warning=ExperimentalWarning $bank $action $key
    if ($LASTEXITCODE -ne 0 -or !$res) {throw '当前资料无法读取，请刷新后重试。'}
    return ($res | ConvertFrom-Json)
}
[xml]$view=@'
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
 Title="大肥鱼 · 本机记忆库" Width="970" Height="670" MinWidth="750" MinHeight="480"
 WindowStartupLocation="CenterScreen" FontFamily="Microsoft YaHei UI" FontSize="14" Background="#F5F7FA" Foreground="#192C41">
 <Grid>
  <Grid.ColumnDefinitions><ColumnDefinition Width="226"/><ColumnDefinition Width="*"/></Grid.ColumnDefinitions>
  <Border Background="#142B40" Padding="16,25,16,20">
   <DockPanel>
    <StackPanel DockPanel.Dock="Top" Margin="7,0,0,20">
     <TextBlock Text="大肥鱼记忆库" FontWeight="Bold" FontSize="21" Foreground="White"/>
     <TextBlock Name="Totals" Margin="0,7,0,0" FontSize="12" Foreground="#96D9CA"/>
    </StackPanel>
    <TextBlock DockPanel.Dock="Bottom" FontSize="12" Foreground="#A8C2D2" Margin="7,14,0,0" Text="仅在本机查看  ·  只读"/>
    <ListBox Name="Menu" BorderThickness="0" Background="Transparent" ScrollViewer.HorizontalScrollBarVisibility="Disabled" HorizontalContentAlignment="Stretch">
     <ListBox.ItemTemplate><DataTemplate>
      <DockPanel Margin="6,9">
       <TextBlock DockPanel.Dock="Right" Margin="6,0,1,0" Text="{Binding CountText}" FontSize="13" VerticalAlignment="Center"/>
       <TextBlock Text="{Binding Title}" ToolTip="{Binding Title}" TextTrimming="CharacterEllipsis"/>
      </DockPanel>
     </DataTemplate></ListBox.ItemTemplate>
     <ListBox.ItemContainerStyle><Style TargetType="ListBoxItem">
      <Setter Property="Foreground" Value="#E6EFF6"/><Setter Property="Background" Value="Transparent"/>
      <Setter Property="Template"><Setter.Value><ControlTemplate TargetType="ListBoxItem">
       <Border Margin="0,2" Padding="2,0" CornerRadius="5" Background="{TemplateBinding Background}"><ContentPresenter/></Border>
       <ControlTemplate.Triggers>
        <Trigger Property="IsMouseOver" Value="True"><Setter Property="Background" Value="#254258"/></Trigger>
        <Trigger Property="IsSelected" Value="True"><Setter Property="Background" Value="#147766"/><Setter Property="Foreground" Value="White"/></Trigger>
       </ControlTemplate.Triggers>
      </ControlTemplate></Setter.Value></Setter>
     </Style></ListBox.ItemContainerStyle>
    </ListBox>
   </DockPanel>
  </Border>
  <Grid Grid.Column="1" Margin="24">
   <Grid.RowDefinitions><RowDefinition Height="Auto"/><RowDefinition Height="Auto"/><RowDefinition Height="*"/><RowDefinition Height="105"/><RowDefinition Height="Auto"/></Grid.RowDefinitions>
   <StackPanel>
    <TextBlock Name="Heading" FontSize="22" FontWeight="Bold" TextTrimming="CharacterEllipsis"/>
    <TextBlock Name="Caption" Margin="0,6,0,17" FontSize="13" Foreground="#52687D" TextWrapping="Wrap"/>
   </StackPanel>
   <DockPanel Grid.Row="1" Margin="0,0,0,14">
    <Button Name="Refresh" DockPanel.Dock="Right" Content="刷新" Padding="17,7" Margin="10,0,0,0" BorderThickness="0" Background="#147766" Foreground="White"/>
    <TextBlock Text="搜索" VerticalAlignment="Center" Margin="0,0,10,0"/>
    <TextBox Name="Search" Padding="9,6" Background="White" BorderBrush="#C8D5DF" MaxLength="120"/>
   </DockPanel>
   <DataGrid Name="Results" Grid.Row="2" AutoGenerateColumns="False" IsReadOnly="True" CanUserAddRows="False" HeadersVisibility="Column" SelectionMode="Single" CanUserReorderColumns="False" GridLinesVisibility="Horizontal" HorizontalGridLinesBrush="#E5ECEF" Background="White" BorderBrush="#DCE5EA" RowHeight="36" ColumnHeaderHeight="34" FontSize="13.5" VerticalScrollBarVisibility="Auto">
    <DataGrid.Resources>
     <Style TargetType="DataGridColumnHeader"><Setter Property="Padding" Value="10,6"/><Setter Property="Background" Value="#E4EFF0"/><Setter Property="Foreground" Value="#245E5A"/></Style>
     <Style TargetType="TextBlock"><Setter Property="VerticalAlignment" Value="Center"/><Setter Property="Padding" Value="9,0"/><Setter Property="TextTrimming" Value="CharacterEllipsis"/></Style>
    </DataGrid.Resources>
    <DataGrid.Columns>
     <DataGridTextColumn Binding="{Binding label}" Header="词条" Width="170"/>
     <DataGridTextColumn Binding="{Binding kind}" Header="类型" Width="86"/>
     <DataGridTextColumn Binding="{Binding text}" Header="内容" Width="*"/>
    </DataGrid.Columns>
   </DataGrid>
   <TextBox Name="Detail" Grid.Row="3" Margin="0,12,0,0" IsReadOnly="True" Background="White" BorderBrush="#DCE5EA" Padding="12,9" TextWrapping="Wrap" VerticalScrollBarVisibility="Auto"/>
   <TextBlock Name="Status" Grid.Row="4" Margin="0,10,0,0" Foreground="#52687D" FontSize="12" TextWrapping="Wrap"/>
  </Grid>
 </Grid>
</Window>
'@
$window=[Windows.Markup.XamlReader]::Load([Xml.XmlNodeReader]::new($view))
foreach ($name in 'Menu','Heading','Caption','Refresh','Search','Results','Detail','Status','Totals') {
    Set-Variable -Name $name -Value ($window.FindName($name))
}
$script:rows=@()
function Show-FishMatches {
    $term=$Search.Text.Trim()
    $hits=@($script:rows | Where-Object { $_ -and (($_.label+' '+$_.kind+' '+$_.text).IndexOf($term,[StringComparison]::OrdinalIgnoreCase) -ge 0) })
    $Results.ItemsSource=$hits
    $Status.Text="匹配 $($hits.Count) / $($script:rows.Count) 条   ·   选择一条查看详情   ·   刷新可读取新记录"
    if ($hits.Count) {$Results.SelectedIndex=0; $Results.ScrollIntoView($hits[0])}
    else {$Detail.Text=if($term){'没有匹配的内容，请换个关键词。'}else{'还没有可查看的记录。'}}
}
function Show-FishSection {
    $script:rows=@()
    $Results.ItemsSource=$null
    $Detail.Clear()
    $Search.Clear()
    $item=$Menu.SelectedItem
    if (!$item) { return }
    $Heading.Text=$item.Title
    $Results.Columns[0].Header=if($item.Key -in @('phrases','modern')){'词条'}else{'时间（北京时间）'}
    $Caption.Text=switch ($item.Key) {
        'phrases' {'整理自蛋挞的《热梗世界书 3.1》。标为“仅理解”的梗只用于看懂对方的意思。'}
        'modern' {'现代汉语常用词表与中文网络梗词库选词改写。网络词库作者 sky、楠，CC BY 4.0。标为“仅理解”的说法只供辨认。'}
        'videos' {'本机记录的作品标题和作者。标题不能证明已看完整条视频。'}
        default {'仅显示这个单聊已留存的文字，最多 5000 条。可搜“喜欢”“别叫我”等原话。'}
    }
    try {
        $response=Read-FishLibrary read $item.Key
        $script:rows=@($response.rows | Where-Object {$_})
        Show-FishMatches
    } catch { $Status.Text='会话权限已变化或暂时无法读取，请刷新。' }
}
function Update-FishLibrary {
    $previous=$Menu.SelectedItem.Key
    $Menu.ItemsSource=$null
    $Heading.Text='本机记忆库'
    $Caption.Text=''
    $Totals.Text=''
    try {
        $data=Read-FishLibrary list
        $all=@([PSCustomObject]@{Title='热梗词库';CountText=$data.phrases;Key='phrases'},
               [PSCustomObject]@{Title='现代汉语';CountText=$data.modern;Key='modern'},
               [PSCustomObject]@{Title='视频资料';CountText=$data.videos;Key='videos'})
        $sum=0
        foreach ($person in $data.people) {
            $sum+=$person.count
            $title=$person.name
            if (@($data.people | Where-Object {$_.name -eq $person.name}).Count -gt 1) { $title+=' · '+$person.key.Substring(0,5) }
            $all+=[PSCustomObject]@{Title=$title;Key=$person.key;CountText=$person.count}
        }
        $Totals.Text="$(@($data.people).Count) 个单聊   /   $sum 条文字"
        $Menu.ItemsSource=$all
        $Menu.SelectedIndex=[Math]::Max(0,[Array]::IndexOf([string[]]$all.Key,[string]$previous))
    } catch { $Status.Text='记忆库暂时无法读取，请确认大肥鱼的本机数据目录后刷新。' }
}
$Results.Add_SelectionChanged({$Detail.Text=[string]$Results.SelectedItem.text})
$Menu.Add_SelectionChanged({Show-FishSection})
$Search.Add_TextChanged({Show-FishMatches})
$Refresh.Add_Click({Update-FishLibrary})
Update-FishLibrary
if ($Check) {
    if ($Results.Items.Count -ne 147) {throw "未加载词库 $($Status.Text)"}
    $Search.Text='烂手回冬'
    if ($Results.Items.Count -ne 1 -or $Detail.Text -notmatch '越帮越忙'){throw '检索未通过'}
    $Menu.SelectedIndex=1
    if ($Results.Items.Count -ne 192 -or $Search.Text){throw '现代汉语词库未完整加载'}
    $Search.Text='电子榨菜'
    if ($Results.Items.Count -ne 1 -or $Detail.Text -notmatch '吃饭'){throw '现代汉语检索未通过'}
    Update-FishLibrary
    if ($Menu.SelectedIndex -ne 1) {throw '刷新未通过'}
    $Menu.SelectedIndex=2
    if ($Menu.SelectedItem.Key -ne 'videos' -or $Search.Text) {throw '切换视频资料未通过'}
    $window.Measure([Windows.Size]::new(970,670))
    $window.Arrange([Windows.Rect]::new(0,0,970,670))
    $window.Close()
    Write-Output 'PASS · 载入、检索、切换、刷新'
} else { [void]$window.ShowDialog() }
