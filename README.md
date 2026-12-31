# EDUVERSE (first milestone)
Needs Node 22.13+.

    npm install
    cp .env.example .env   # add LiveKit keys for video (cloud.livekit.io)
    npm test
    npm start              # http://localhost:3000

Try it: register a teacher and a student in two tabs, create a classroom, join with its code, then start the class. Tables are created automatically. Use HTTPS when deploying (needed for camera and mic on other devices).

Working: teacher/student accounts, classrooms, ringing invitations while the app is open, accept/decline, attendance time, LiveKit video/audio/screen share.

Not built yet: admin, email verification and password recovery, profiles, enrollment approval, chat, materials, assignments, calendar, announcements, background push (FCM/Web Push), host mute/remove, hand raise, React/TypeScript/Tailwind UI, PostgreSQL with migrations (SQLite for now).
