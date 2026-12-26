@echo off
rem Double-clic : installe HouijiStore ou le met a jour. Windows demande une autorisation.
powershell -NoProfile -ExecutionPolicy Bypass -Command "Start-Process powershell -Verb RunAs -ArgumentList '-NoExit -NoProfile -ExecutionPolicy Bypass -File \"%~dp0installer.ps1\"'"
