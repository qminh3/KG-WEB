@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo ========================================================
echo   DANG KHOI DONG PHAN MEM KIEN GO...
echo   Trinh duyet se tu dong mo tai: http://localhost:5173
echo   (Giu cua so nay mo trong khi su dung phan mem)
echo ========================================================
start "" cmd /c "timeout /t 3 >nul & start http://localhost:5173"
call npm run dev
pause
