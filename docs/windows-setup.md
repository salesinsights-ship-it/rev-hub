# Run the Suraasa CRM on your Windows computer

This puts the whole CRM on one Windows computer: the program, and a PostgreSQL database that holds your data.
Nothing goes to Oracle, Vercel or any other cloud service, and it costs nothing.

## What you need

- Windows 10 or 11 (64-bit), with at least 4 GB of free disk space and an internet connection.
- Permission to install programs on the computer. Windows will ask you to click **Yes** a few times.
- A GitHub account that can open the `salesinsights-ship-it/suraasa-crm` repository.
- About 20 minutes the first time. After that, starting the CRM takes under a minute.

## 1. Download

1. Open <https://github.com/salesinsights-ship-it/suraasa-crm> in your browser and sign in to GitHub.
2. Click the green **Code** button, then **Download ZIP**.
3. Open your **Downloads** folder, right-click `suraasa-crm-main.zip` and choose **Extract All**, then **Extract**.

## 2. Double-click "Start CRM"

1. In the extracted folder, double-click **Start CRM** (the file `Start CRM.bat`).
2. If Windows says **"Windows protected your PC"**, click **More info**, then **Run anyway**.
3. A black window opens and works through the steps. Leave it open, and:
   - click **Yes** whenever Windows asks for permission (it installs Git, Node.js and PostgreSQL, if they are missing);
   - if a **GitHub sign-in** window opens, sign in. The CRM is then copied to `C:\Users\<you>\SuraasaCRM\suraasa-crm`;
   - if it asks for the **Google sign-in values**, press **Enter** to skip for now (see step 4).
   - if PostgreSQL was already installed on this computer, it asks once for the **PostgreSQL admin password**: the one
     typed when PostgreSQL was installed. The CRM uses it only to create its own database, `suraasa_crm`, and does not
     save it. Other databases are not touched, and a PostgreSQL on a port other than 5432 is found by itself.

You can delete the downloaded ZIP and the extracted folder afterwards. The CRM now lives in the folder above.

## 3. What you should see when it works

- The black window ends with a box saying **The CRM is running: http://localhost:3000**.
- Your browser opens the **Suraasa CRM sign-in page**.
- A **Suraasa CRM** shortcut appears on your desktop.

Keep the black window open while you use the CRM. Closing it stops the CRM. Next time, double-click the
**Suraasa CRM** shortcut on the desktop. It also picks up any updates to the CRM before starting.

The CRM starts with 2,000 made-up schools, contacts, leads and deals (marked "Sample data") so you can try things.
To remove them, double-click **Remove sample data** in the CRM folder. They are never added again.

## 4. Signing in with Google

Until your Google Workspace admin has created the CRM's sign-in app, the sign-in page says
**"Google sign-in is not set up on this CRM yet"**, and nobody can sign in. That step is still required:

1. Send your Workspace admin [google-sign-in.md](google-sign-in.md). It takes them about 10 minutes and is free.
   They add `http://localhost:3000` and `http://localhost:3000/api/auth/callback/google` to the sign-in app.
   "localhost" means "this computer": Google sends you back to the CRM running on your own computer.
2. They give you two values: a **Client ID** and a **Client secret**.
3. Double-click the **Suraasa CRM** shortcut. It asks for the two values once; paste them in. They are kept only in
   the CRM folder on this computer.
4. Sign in with your suraasa.com Google account. You must also be added as a CRM user. The first admins (Anisha,
   Shrayansh and Manish) are already added; they sign in first and add everyone else under Settings > Users and teams.

## Good to know

- **Only this computer can open the CRM.** It answers at `http://localhost:3000` on this computer only. Colleagues
  cannot reach it from their own computers.
- **Your data is only on this computer.** It is not backed up anywhere else yet. If the computer is lost or breaks,
  the data goes with it.
- **Where things are:** the CRM is in `C:\Users\<you>\SuraasaCRM\suraasa-crm`. Its settings, including passwords,
  are in the `.env` file there: keep it private. If the setup installed PostgreSQL, the database admin password is
  in `C:\Users\<you>\AppData\Local\SuraasaCRM\postgres-admin-password.txt`.

## If something goes wrong

The black window always ends with a red **SETUP STOPPED** or **STOPPED** message and a **What to do** line.
The most likely ones:

| What you see | What to do |
|---|---|
| Nothing happens, or "Windows protected your PC" | Click **More info**, then **Run anyway**. If the window flashes and closes, right-click `Start CRM.bat` and choose **Run as administrator**. |
| Stopped while installing Git, Node.js or PostgreSQL | Run it again and click **Yes** when Windows asks. If it says the Windows installer tool (winget) is missing, open the Microsoft Store, install **App Installer**, and run it again. |
| The browser says "This site can't be reached" | The black window was closed, so the CRM stopped. Double-click the **Suraasa CRM** shortcut. |
| "Port 3000 ... is taken by another program" | Restart the computer and double-click the shortcut again. |
| It asks for the "PostgreSQL admin password" | PostgreSQL was already on this computer before the CRM. Type the password chosen when it was installed (nothing shows while you type). You get three tries. If nobody knows it, tell the CRM team. |

If it stops twice in the same place, send the CRM team the file `.local\setup.log` from the CRM folder and the
file `windows-setup-log.txt` from `C:\Users\<you>\AppData\Local\SuraasaCRM`. They contain no passwords.
